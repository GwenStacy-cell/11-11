import type { BroadcastMessage, FoundUser, UserProfile } from '../types';
import { saveKnownProfile } from './knownUsers';
import { hashEmailKey } from './googleAuth';

const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const TOPIC_PREFIX = '11-11-live/v2';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeUtf8String(str: string): Uint8Array<ArrayBuffer> {
  const bytes = encoder.encode(str);
  const out = new Uint8Array(new ArrayBuffer(2 + bytes.length));
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function encodeRemainingLength(len: number): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  let x = len;
  do {
    let digit = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) digit |= 0x80;
    bytes.push(digit);
  } while (x > 0);
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function buildConnectPacket(
  clientId: string,
  keepAliveSec: number,
  willTopic?: string,
  willPayload?: string
): Uint8Array<ArrayBuffer> {
  const protoName = encodeUtf8String('MQTT');
  const protoLevel = new Uint8Array([0x04]); // MQTT 3.1.1

  let flags = 0x02; // Clean Session
  if (willTopic && willPayload !== undefined) {
    flags |= 0x04; // Will Flag
    flags |= 0x20; // Will Retain (QoS 0)
  }

  const varHeader = concatBytes(
    protoName,
    protoLevel,
    new Uint8Array([flags, (keepAliveSec >> 8) & 0xff, keepAliveSec & 0xff])
  );

  const parts: Uint8Array[] = [encodeUtf8String(clientId)];
  if (willTopic && willPayload !== undefined) {
    parts.push(encodeUtf8String(willTopic));
    parts.push(encodeUtf8String(willPayload));
  }
  const payload = concatBytes(...parts);
  const remLen = encodeRemainingLength(varHeader.length + payload.length);
  return concatBytes(new Uint8Array([0x10]), remLen, varHeader, payload);
}

function buildPublishPacket(
  topic: string,
  payloadStr: string,
  retain: boolean,
  qos: 0 | 1,
  packetId: number
): Uint8Array<ArrayBuffer> {
  const topicBytes = encodeUtf8String(topic);
  const payloadBytes = encoder.encode(payloadStr);
  const pidBytes = qos > 0 ? new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]) : new Uint8Array(0);
  const headerByte = 0x30 | (qos << 1) | (retain ? 0x01 : 0x00);
  const body = concatBytes(topicBytes, pidBytes, payloadBytes);
  return concatBytes(new Uint8Array([headerByte]), encodeRemainingLength(body.length), body);
}

function buildSubscribePacket(topics: string[], packetId: number, qos: 0 | 1 = 1): Uint8Array<ArrayBuffer> {
  const pidBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicParts = topics.map((t) => concatBytes(encodeUtf8String(t), new Uint8Array([qos])));
  const body = concatBytes(pidBytes, ...topicParts);
  return concatBytes(new Uint8Array([0x82]), encodeRemainingLength(body.length), body);
}

function buildUnsubscribePacket(topics: string[], packetId: number): Uint8Array<ArrayBuffer> {
  const pidBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicParts = topics.map((t) => encodeUtf8String(t));
  const body = concatBytes(pidBytes, ...topicParts);
  return concatBytes(new Uint8Array([0xa2]), encodeRemainingLength(body.length), body);
}

function buildPubackPacket(packetId: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(4));
  out.set([0x40, 0x02, (packetId >> 8) & 0xff, packetId & 0xff]);
  return out;
}

type TopicCallback = (topic: string, payload: string, isRetained: boolean) => void;
type PresenceCallback = (pin: string, online: boolean, lastSeen?: number) => void;
type ProfileUpdateCallback = (profile: FoundUser) => void;
type MessageCallback = (msg: BroadcastMessage) => void;
type StatusCallback = (connected: boolean, brokerIndex: number) => void;

interface QueuedPub {
  topic: string;
  payload: string;
  retain: boolean;
  qos: 0 | 1;
}

class CloudNetworkClient {
  private ws: WebSocket | null = null;
  private brokerIndex = 0;
  private myPin = '';
  private clientId = '';
  private connected = false;
  private connecting = false;
  private destroyed = false;
  private packetIdCounter = 1;
  private rxBuffer: Uint8Array = new Uint8Array(0);

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 1500;

  private activeTopics: Set<string> = new Set();
  private outQueue: QueuedPub[] = [];
  private friendPinsWatched: Set<string> = new Set();
  private myLatestProfile: Partial<UserProfile> | null = null;

  private topicListeners: Set<TopicCallback> = new Set();
  private messageListeners: Set<MessageCallback> = new Set();
  private presenceListeners: Set<PresenceCallback> = new Set();
  private profileListeners: Set<ProfileUpdateCallback> = new Set();
  private statusListeners: Set<StatusCallback> = new Set();

  // Cached online presence map
  private onlineMap: Map<string, boolean> = new Map();

  private nextPacketId(): number {
    this.packetIdCounter = (this.packetIdCounter % 65530) + 1;
    return this.packetIdCounter;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  isFriendOnline(pin: string): boolean {
    return this.onlineMap.get(pin) === true;
  }

  init(myPin: string, profile?: Partial<UserProfile>) {
    if (typeof window === 'undefined' || !myPin) return;
    const isSamePin = this.myPin === myPin;
    if (!isSamePin && this.myPin) {
      // Switching PIN (e.g. collision resolution during onboarding)
      this._cleanupSocket();
      this.activeTopics.clear();
      this.friendPinsWatched.clear();
      this.outQueue = [];
    }
    this.myPin = myPin;
    if (profile) {
      this.myLatestProfile = profile;
    }

    if (isSamePin && (this.connected || this.connecting)) {
      if (this.connected && profile) {
        this.publishProfile(myPin, profile);
      }
      return;
    }

    this.destroyed = false;
    this.clientId = `11-11-${myPin}-${Math.random().toString(36).slice(2, 8)}`;

    this.activeTopics.add(`${TOPIC_PREFIX}/inbox/${myPin}`);
    this.activeTopics.add(`${TOPIC_PREFIX}/req/${myPin}/+`);
    this.activeTopics.add(`${TOPIC_PREFIX}/resp/${myPin}/+`);
    this.activeTopics.add(`${TOPIC_PREFIX}/missed/${myPin}/+`);

    this._connect();
  }

  private _connect() {
    if (this.destroyed || typeof WebSocket === 'undefined') return;
    this._cleanupSocket();
    this.connecting = true;
    this.rxBuffer = new Uint8Array(0);

    const url = BROKERS[this.brokerIndex % BROKERS.length];
    try {
      const ws = new WebSocket(url, 'mqtt');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      const connectTimeout = setTimeout(() => {
        if (!this.connected && this.ws === ws) {
          try { ws.close(); } catch {}
        }
      }, 6000);

      ws.onopen = () => {
        if (this.ws !== ws) return;
        const willTopic = `${TOPIC_PREFIX}/presence/${this.myPin}`;
        const willPayload = JSON.stringify({ online: false, lastSeen: Date.now() });
        const pkt = buildConnectPacket(this.clientId, 25, willTopic, willPayload);
        ws.send(pkt);
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        if (event.data instanceof ArrayBuffer) {
          this._handleBytes(new Uint8Array(event.data), connectTimeout);
        }
      };

      ws.onerror = () => {
        clearTimeout(connectTimeout);
      };

      ws.onclose = () => {
        clearTimeout(connectTimeout);
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (wasConnected) {
          this.statusListeners.forEach((fn) => fn(false, this.brokerIndex));
        }
        if (!this.destroyed) {
          // Rotate broker on failure
          if (!wasConnected) {
            this.brokerIndex = (this.brokerIndex + 1) % BROKERS.length;
          }
          this._scheduleReconnect();
        }
      };
    } catch {
      this.connecting = false;
      this.brokerIndex = (this.brokerIndex + 1) % BROKERS.length;
      this._scheduleReconnect();
    }
  }

  private _cleanupSocket() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.connected = false;
    this.connecting = false;
  }

  private _scheduleReconnect() {
    if (this.reconnectTimer || this.destroyed) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(10000, Math.round(this.reconnectDelay * 1.4));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connect();
    }, delay);
  }

  private _handleBytes(chunk: Uint8Array, connectTimeout: ReturnType<typeof setTimeout>) {
    this.rxBuffer = concatBytes(this.rxBuffer, chunk);

    while (this.rxBuffer.length >= 2) {
      const byte0 = this.rxBuffer[0];
      const packetType = (byte0 >> 4) & 0x0f;

      // Decode remaining length
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let encodedComplete = false;
      while (idx < this.rxBuffer.length) {
        const digit = this.rxBuffer[idx];
        remLen += (digit & 0x7f) * multiplier;
        idx++;
        if ((digit & 0x80) === 0) {
          encodedComplete = true;
          break;
        }
        multiplier *= 128;
        if (idx > 4) {
          // Malformed packet — reset buffer
          this.rxBuffer = new Uint8Array(0);
          return;
        }
      }

      if (!encodedComplete || this.rxBuffer.length < idx + remLen) {
        // Wait for more bytes
        return;
      }

      const body = this.rxBuffer.slice(idx, idx + remLen);
      this.rxBuffer = this.rxBuffer.slice(idx + remLen);

      if (packetType === 2) {
        // CONNACK
        clearTimeout(connectTimeout);
        const returnCode = body[1];
        if (returnCode === 0) {
          this.connected = true;
          this.connecting = false;
          this.reconnectDelay = 1500;
          this._onConnected();
        } else {
          try { this.ws?.close(); } catch {}
        }
      } else if (packetType === 3) {
        // PUBLISH
        const qos = (byte0 >> 1) & 0x03;
        const isRetained = (byte0 & 0x01) === 1;
        if (body.length < 2) continue;
        const topicLen = (body[0] << 8) | body[1];
        if (body.length < 2 + topicLen) continue;
        const topic = decoder.decode(body.slice(2, 2 + topicLen));
        let offset = 2 + topicLen;
        if (qos > 0) {
          if (body.length < offset + 2) continue;
          const pid = (body[offset] << 8) | body[offset + 1];
          offset += 2;
          if (qos === 1 && this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(buildPubackPacket(pid));
          }
        }
        const payload = decoder.decode(body.slice(offset));
        this._dispatchTopicMessage(topic, payload, isRetained);
      }
      // PUBACK (4), SUBACK (9), UNSUBACK (11), PINGRESP (13) safely consumed
    }
  }

  private _onConnected() {
    this.statusListeners.forEach((fn) => fn(true, this.brokerIndex));

    // Start keepalive PINGREQ every 22s
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(new Uint8Array([0xc0, 0x00]));
      }
    }, 22000);

    // Subscribe to all tracked topics
    const topics = Array.from(this.activeTopics);
    if (topics.length > 0 && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(buildSubscribePacket(topics, this.nextPacketId(), 1));
    }

    // Publish online presence (retained)
    this._rawPublish(
      `${TOPIC_PREFIX}/presence/${this.myPin}`,
      JSON.stringify({ online: true, ts: Date.now() }),
      true,
      1
    );

    // Publish profile to global directory if we have it
    if (this.myLatestProfile) {
      this.publishProfile(this.myPin, this.myLatestProfile);
    }

    // Flush queued outbound messages
    const q = this.outQueue.splice(0, this.outQueue.length);
    q.forEach((item) => {
      this._rawPublish(item.topic, item.payload, item.retain, item.qos);
    });
  }

  private _rawPublish(topic: string, payload: string, retain: boolean, qos: 0 | 1) {
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        const pkt = buildPublishPacket(topic, payload, retain, qos, this.nextPacketId());
        this.ws.send(pkt);
        return;
      } catch {}
    }
    // Queue non-chunk reliable messages when offline
    if (qos === 1 || retain) {
      if (this.outQueue.length < 50) {
        this.outQueue.push({ topic, payload, retain, qos });
      }
    }
  }

  private _subscribe(topics: string[]) {
    const fresh: string[] = [];
    topics.forEach((t) => {
      if (!this.activeTopics.has(t)) {
        this.activeTopics.add(t);
        fresh.push(t);
      }
    });
    if (fresh.length > 0 && this.connected && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(buildSubscribePacket(fresh, this.nextPacketId(), 1));
    }
  }

  private _unsubscribe(topics: string[]) {
    const existing = topics.filter((t) => this.activeTopics.has(t));
    existing.forEach((t) => this.activeTopics.delete(t));
    if (existing.length > 0 && this.connected && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(buildUnsubscribePacket(existing, this.nextPacketId()));
    }
  }

  private _dispatchTopicMessage(topic: string, payload: string, isRetained: boolean) {
    this.topicListeners.forEach((fn) => fn(topic, payload, isRetained));

    if (!payload) return; // Empty payload = retained message cleared

    try {
      const data = JSON.parse(payload);

      if (topic.startsWith(`${TOPIC_PREFIX}/presence/`)) {
        const pin = topic.slice(`${TOPIC_PREFIX}/presence/`.length);
        const online = Boolean(data.online);
        this.onlineMap.set(pin, online);
        this.presenceListeners.forEach((fn) => fn(pin, online, data.lastSeen));
        return;
      }

      if (topic.startsWith(`${TOPIC_PREFIX}/profile/`)) {
        const pin = topic.slice(`${TOPIC_PREFIX}/profile/`.length);
        if (data && data.name) {
          saveKnownProfile({ pin, ...data });
          const found: FoundUser = {
            pin,
            name: data.name,
            avatar: data.avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
            banner: data.banner,
            noteStatus: data.noteStatus,
            bio: data.bio,
            age: data.age,
            accentColor: data.accentColor,
          };
          this.profileListeners.forEach((fn) => fn(found));
        }
        return;
      }

      if (
        topic.startsWith(`${TOPIC_PREFIX}/inbox/`) ||
        topic.startsWith(`${TOPIC_PREFIX}/req/`) ||
        topic.startsWith(`${TOPIC_PREFIX}/resp/`) ||
        topic.startsWith(`${TOPIC_PREFIX}/missed/`)
      ) {
        const msg = data as BroadcastMessage;
        if (msg.profile && msg.senderPin) {
          saveKnownProfile({ pin: msg.senderPin, ...msg.profile });
        }

        // Auto-clear consumed persistent resp / missed messages on broker so they don't replay on reload
        if (topic.startsWith(`${TOPIC_PREFIX}/resp/${this.myPin}/`)) {
          this._rawPublish(topic, '', true, 1);
        } else if (topic.startsWith(`${TOPIC_PREFIX}/missed/${this.myPin}/`)) {
          this._rawPublish(topic, '', true, 1);
        }

        this.messageListeners.forEach((fn) => fn(msg));
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  // ── Public Walkie API ─────────────────────────────────────────────────────

  publishProfile(pin: string, profile: Partial<UserProfile>) {
    if (!pin) return;
    this.myLatestProfile = profile;
    const payload = JSON.stringify({
      pin,
      email: profile.email || undefined,
      name: profile.name || `User #${pin}`,
      age: profile.age,
      avatar: profile.avatar || '',
      banner: profile.banner || '',
      noteStatus: profile.noteStatus || '',
      bio: profile.bio || '',
      accentColor: profile.accentColor || '#818cf8',
      themeId: profile.themeId || 'slate',
      updatedAt: Date.now(),
    });
    saveKnownProfile({ pin, ...profile, name: profile.name || `User #${pin}` });
    this._rawPublish(`${TOPIC_PREFIX}/profile/${pin}`, payload, true, 1);
  }

  reconnectIfNeeded() {
    if (this.destroyed || !this.myPin) return;
    if (!this.connected && !this.connecting) {
      this._connect();
    } else if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
      // Send lightweight ping & re-assert presence on phone wake
      try {
        this.ws.send(new Uint8Array([0xc0, 0x00]));
        this._rawPublish(
          `${TOPIC_PREFIX}/presence/${this.myPin}`,
          JSON.stringify({ online: true, ts: Date.now() }),
          true,
          1
        );
      } catch {
        this._connect();
      }
    }
  }

  async publishGmailAccount(
    email: string,
    pin: string,
    profile: Partial<UserProfile>,
    friendPins: string[] = []
  ) {
    if (!email || !pin) return;
    const key = await hashEmailKey(email);
    const payload = JSON.stringify({
      pin,
      email: email.trim().toLowerCase(),
      name: profile.name || `User #${pin}`,
      age: profile.age,
      avatar: profile.avatar || '',
      banner: profile.banner || '',
      noteStatus: profile.noteStatus || '',
      bio: profile.bio || '',
      accentColor: profile.accentColor || '#818cf8',
      themeId: profile.themeId || 'slate',
      friendPins,
      updatedAt: Date.now(),
    });
    this._rawPublish(`${TOPIC_PREFIX}/accounts/${key}`, payload, true, 1);
    this.publishProfile(pin, { ...profile, email: email.trim().toLowerCase() });
  }

  async lookupAccountByEmail(
    email: string,
    timeoutMs = 2200
  ): Promise<(Partial<UserProfile> & { pin: string; friendPins?: string[]; online?: boolean }) | null> {
    const normalized = email.trim().toLowerCase();
    if (!normalized || !normalized.includes('@')) return null;

    const key = await hashEmailKey(normalized);
    const accTopic = `${TOPIC_PREFIX}/accounts/${key}`;

    return new Promise((resolve) => {
      const startLookup = () => {
        if (!this.connected) {
          resolve(null);
          return;
        }

        let done = false;
        const finish = (res: (Partial<UserProfile> & { pin: string; friendPins?: string[]; online?: boolean }) | null) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          this.topicListeners.delete(onTopic);
          this._unsubscribe([accTopic]);
          resolve(res);
        };

        const timer = setTimeout(() => finish(null), timeoutMs);

        const onTopic: TopicCallback = (topic, payload) => {
          if (topic === accTopic) {
            if (!payload) {
              finish(null);
              return;
            }
            try {
              const data = JSON.parse(payload);
              if (data && data.pin) {
                finish({
                  pin: String(data.pin),
                  email: data.email || normalized,
                  name: data.name,
                  age: data.age,
                  avatar: data.avatar,
                  banner: data.banner,
                  noteStatus: data.noteStatus,
                  bio: data.bio,
                  accentColor: data.accentColor,
                  themeId: data.themeId,
                  friendPins: Array.isArray(data.friendPins) ? data.friendPins : [],
                  online: this.onlineMap.get(String(data.pin)),
                });
              }
            } catch {}
          }
        };

        this.topicListeners.add(onTopic);
        this._unsubscribe([accTopic]);
        setTimeout(() => {
          if (!done) this._subscribe([accTopic]);
        }, 30);
      };

      if (this.connected) {
        startLookup();
      } else {
        let waited = false;
        const onStat: StatusCallback = (ok) => {
          if (ok && !waited) {
            waited = true;
            clearTimeout(waitTimer);
            this.statusListeners.delete(onStat);
            startLookup();
          }
        };
        this.statusListeners.add(onStat);
        if (!this.connecting) this._connect();
        const waitTimer = setTimeout(() => {
          if (!waited) {
            waited = true;
            this.statusListeners.delete(onStat);
            resolve(null);
          }
        }, 1800);
      }
    });
  }

  watchFriends(pins: string[]) {
    const cleanPins = pins.filter((p) => p && p !== this.myPin);
    const nextSet = new Set(cleanPins);

    // Unsubscribe removed friends
    const toUnsub: string[] = [];
    this.friendPinsWatched.forEach((p) => {
      if (!nextSet.has(p)) {
        toUnsub.push(`${TOPIC_PREFIX}/presence/${p}`, `${TOPIC_PREFIX}/profile/${p}`);
      }
    });
    if (toUnsub.length > 0) this._unsubscribe(toUnsub);

    // Subscribe new friends
    const toSub: string[] = [];
    nextSet.forEach((p) => {
      if (!this.friendPinsWatched.has(p)) {
        toSub.push(`${TOPIC_PREFIX}/presence/${p}`, `${TOPIC_PREFIX}/profile/${p}`);
      }
    });
    if (toSub.length > 0) this._subscribe(toSub);
    this.friendPinsWatched = nextSet;
  }

  lookupProfile(pin: string, timeoutMs = 1800): Promise<(FoundUser & { online?: boolean }) | null> {
    const cleanPin = pin.replace(/\D/g, '').trim();
    if (!cleanPin || cleanPin === this.myPin) return Promise.resolve(null);

    return new Promise((resolve) => {
      const startLookup = () => {
        if (!this.connected) {
          resolve(null);
          return;
        }

        const profTopic = `${TOPIC_PREFIX}/profile/${cleanPin}`;
        const presTopic = `${TOPIC_PREFIX}/presence/${cleanPin}`;
        let found: (FoundUser & { online?: boolean }) | null = null;
        let onlineState: boolean | undefined = this.onlineMap.get(cleanPin);
        let done = false;
        let graceTimer: ReturnType<typeof setTimeout> | null = null;

        const finish = (res: (FoundUser & { online?: boolean }) | null) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (graceTimer) clearTimeout(graceTimer);
          this.topicListeners.delete(onTopic);
          if (!this.friendPinsWatched.has(cleanPin)) {
            this._unsubscribe([profTopic, presTopic]);
          }
          resolve(res);
        };

        const timer = setTimeout(() => {
          finish(found ? { ...found, online: onlineState } : null);
        }, timeoutMs);

        const onTopic: TopicCallback = (topic, payload) => {
          if (topic === presTopic && payload) {
            try {
              const p = JSON.parse(payload);
              onlineState = Boolean(p.online);
              if (found) found.online = onlineState;
            } catch {}
          } else if (topic === profTopic) {
            if (!payload) {
              finish(null);
              return;
            }
            try {
              const data = JSON.parse(payload);
              if (data && data.name) {
                found = {
                  pin: cleanPin,
                  name: data.name,
                  avatar: data.avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
                  banner: data.banner,
                  noteStatus: data.noteStatus,
                  bio: data.bio,
                  age: data.age,
                  accentColor: data.accentColor,
                  online: onlineState,
                };
                // Brief 160ms grace window to capture presence retained message if arriving second
                graceTimer = setTimeout(() => {
                  finish(found ? { ...found, online: onlineState } : null);
                }, 160);
              }
            } catch {}
          }
        };

        this.topicListeners.add(onTopic);

        // Force fresh subscription so broker immediately delivers retained messages
        this._unsubscribe([profTopic, presTopic]);
        setTimeout(() => {
          if (!done) this._subscribe([profTopic, presTopic]);
        }, 30);
      };

      if (this.connected) {
        startLookup();
      } else {
        // Wait briefly for socket to finish connecting before failing
        let waited = false;
        const onStat: StatusCallback = (ok) => {
          if (ok && !waited) {
            waited = true;
            clearTimeout(waitTimer);
            this.statusListeners.delete(onStat);
            startLookup();
          }
        };
        this.statusListeners.add(onStat);
        if (!this.connecting) this._connect();
        const waitTimer = setTimeout(() => {
          if (!waited) {
            waited = true;
            this.statusListeners.delete(onStat);
            resolve(null);
          }
        }, 1800);
      }
    });
  }

  async isPinTaken(pin: string): Promise<boolean> {
    const profile = await this.lookupProfile(pin, 1200);
    return profile !== null;
  }

  sendFriendRequest(targetPin: string, msg: BroadcastMessage) {
    if (!targetPin || !this.myPin) return;
    const json = JSON.stringify(msg);
    // Retained so recipient sees it even if currently offline
    this._rawPublish(`${TOPIC_PREFIX}/req/${targetPin}/${this.myPin}`, json, true, 1);
    // Also send to live inbox
    this._rawPublish(`${TOPIC_PREFIX}/inbox/${targetPin}`, json, false, 1);
  }

  clearIncomingRequest(senderPin: string) {
    if (!this.myPin || !senderPin) return;
    this._rawPublish(`${TOPIC_PREFIX}/req/${this.myPin}/${senderPin}`, '', true, 1);
  }

  sendFriendReply(targetPin: string, msg: BroadcastMessage) {
    if (!targetPin || !this.myPin) return;
    const json = JSON.stringify(msg);
    this._rawPublish(`${TOPIC_PREFIX}/resp/${targetPin}/${this.myPin}`, json, true, 1);
    this._rawPublish(`${TOPIC_PREFIX}/inbox/${targetPin}`, json, false, 1);
    if (msg.type === 'friend-remove') {
      // Clear any lingering request we sent to them or they sent to us
      this._rawPublish(`${TOPIC_PREFIX}/req/${targetPin}/${this.myPin}`, '', true, 1);
      this._rawPublish(`${TOPIC_PREFIX}/req/${this.myPin}/${targetPin}`, '', true, 1);
    }
  }

  sendMessage(targetPin: string, msg: BroadcastMessage) {
    if (!targetPin) return;
    const isRealtimeAudio = msg.type === 'audio-chunk' || msg.type === 'ptt-start' || msg.type === 'ptt-stop';
    const json = JSON.stringify(msg);
    this._rawPublish(`${TOPIC_PREFIX}/inbox/${targetPin}`, json, false, isRealtimeAudio ? 0 : 1);

    // If voice message and friend is currently offline, also retain latest missed clip
    if (msg.type === 'voice-message' && !this.isFriendOnline(targetPin)) {
      this._rawPublish(`${TOPIC_PREFIX}/missed/${targetPin}/${this.myPin}`, json, true, 1);
    }
  }

  onMessage(fn: MessageCallback) {
    this.messageListeners.add(fn);
    return () => { this.messageListeners.delete(fn); };
  }

  onPresence(fn: PresenceCallback) {
    this.presenceListeners.add(fn);
    return () => { this.presenceListeners.delete(fn); };
  }

  onProfileUpdate(fn: ProfileUpdateCallback) {
    this.profileListeners.add(fn);
    return () => { this.profileListeners.delete(fn); };
  }

  onStatusChange(fn: StatusCallback) {
    this.statusListeners.add(fn);
    return () => { this.statusListeners.delete(fn); };
  }
}

export const cloudNetwork = new CloudNetworkClient();
