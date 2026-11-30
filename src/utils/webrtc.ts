import { Peer, DataConnection, MediaConnection } from 'peerjs';
import type { BroadcastMessage } from '../types';
import { walkieBroadcast } from './broadcast';
import { saveKnownProfile } from './knownUsers';

type MessageHandler = (msg: BroadcastMessage) => void;
type CallHandler = (senderPin: string, stream: MediaStream, call: MediaConnection) => void;
type CallEndHandler = (callerPin: string) => void;
type ConnectHandler = (pin: string) => void;

class WalkieP2P {
  private peer: Peer | null = null;
  private myPin: string = '';

  // Persistent data connections: peerId -> DataConnection
  private dataConns: Map<string, DataConnection> = new Map();
  // Outbound pending queues when connection isn't open yet
  private pendingQueues: Map<string, BroadcastMessage[]> = new Map();
  // Full-duplex calls: outbound PTT stream vs inbound stream(s) from friends
  private outboundCall: MediaConnection | null = null;
  private inboundCalls: Map<string, MediaConnection> = new Map();

  private messageListeners: Set<MessageHandler> = new Set();
  private callListeners: Set<CallHandler> = new Set();
  private callEndListeners: Set<CallEndHandler> = new Set();
  private connectListeners: Set<ConnectHandler> = new Set();

  public isConnected = false;
  public myPeerId = '';

  // ── Init ──────────────────────────────────────────────────────────────────

  init(myPin: string) {
    if (this.peer) return;          // Already initialised
    if (typeof window === 'undefined') return;
    this.myPin = myPin;

    const peerId = `tenten-walkie-${myPin}`;
    this.myPeerId = peerId;

    try {
      this.peer = new Peer(peerId, {
        debug: 0,
        config: {
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:global.stun.twilio.com:3478' },
            // Free public TURN to punch through symmetric NATs
            {
              urls: 'turn:openrelay.metered.ca:80',
              username: 'openrelayproject',
              credential: 'openrelayproject',
            },
            {
              urls: 'turn:openrelay.metered.ca:443',
              username: 'openrelayproject',
              credential: 'openrelayproject',
            },
          ],
        },
      });

      this.peer.on('open', (id) => {
        this.isConnected = true;
        this.myPeerId = id;
        console.log('[11:11] P2P ready. PeerID:', id);
      });

      // ── Incoming data connection ───────────────────────────────────────────
      this.peer.on('connection', (conn) => {
        this._bindDataConn(conn);
      });

      // ── Incoming media call (PTT from friend — supports full duplex!) ──────
      this.peer.on('call', (call) => {
        const callerPin = call.peer.replace('tenten-walkie-', '');

        // Close stale inbound call from the same friend if re-dialing, never touch outboundCall
        const prevInbound = this.inboundCalls.get(callerPin);
        if (prevInbound && prevInbound !== call) {
          try { prevInbound.close(); } catch {}
        }
        this.inboundCalls.set(callerPin, call);

        // Answer immediately with no local stream so inbound & outbound channels stay decoupled
        call.answer();

        call.on('stream', (remoteStream) => {
          this.inboundCalls.set(callerPin, call);
          this.callListeners.forEach((fn) => fn(callerPin, remoteStream, call));
        });

        call.on('close', () => {
          if (this.inboundCalls.get(callerPin) === call) {
            this.inboundCalls.delete(callerPin);
            this.callEndListeners.forEach((fn) => fn(callerPin));
          }
        });

        call.on('error', (err) => {
          console.warn('[11:11] Incoming call error:', err);
          if (this.inboundCalls.get(callerPin) === call) {
            this.inboundCalls.delete(callerPin);
            this.callEndListeners.forEach((fn) => fn(callerPin));
          }
        });
      });

      // ── Peer-level errors ──────────────────────────────────────────────────
      this.peer.on('error', (err: any) => {
        if (err?.type === 'peer-unavailable') {
          // Expected — remote peer not online
          return;
        }
        if (err?.type === 'disconnected' || err?.type === 'network') {
          // Try to reconnect
          console.warn('[11:11] Network issue, attempting reconnect…');
          setTimeout(() => {
            if (this.peer && !this.peer.destroyed) {
              try {
                this.peer.reconnect();
              } catch {}
            }
          }, 2000);
        }
        console.warn('[11:11] Peer error:', err?.type || err);
      });

      this.peer.on('disconnected', () => {
        this.isConnected = false;
        // Auto-reconnect once
        setTimeout(() => {
          if (this.peer && !this.peer.destroyed) {
            try {
              this.peer.reconnect();
            } catch {}
          }
        }, 1500);
      });

    } catch (e) {
      console.warn('[11:11] PeerJS init failed:', e);
    }
  }

  // ── Data connection helper ─────────────────────────────────────────────────

  private _bindDataConn(conn: DataConnection) {
    const peerId = conn.peer;

    // De-duplicate: if we already have an open connection to this peer, close the old one
    const existing = this.dataConns.get(peerId);
    if (existing && existing.open) {
      // Keep whichever was opened second (the incoming one)
      try { existing.close(); } catch {}
    }

    conn.on('open', () => {
      this.dataConns.set(peerId, conn);
      const pin = peerId.replace('tenten-walkie-', '');
      this.connectListeners.forEach((fn) => fn(pin));

      // Flush any queued messages
      const queue = this.pendingQueues.get(peerId) || [];
      this.pendingQueues.delete(peerId);
      queue.forEach((msg) => {
        try { conn.send(JSON.stringify(msg)); } catch {}
      });
    });

    conn.on('data', (raw) => {
      try {
        const msg = (typeof raw === 'string' ? JSON.parse(raw) : raw) as BroadcastMessage;
        // Cache profile data whenever we see it
        if (msg.profile && msg.senderPin) {
          saveKnownProfile({ pin: msg.senderPin, ...msg.profile });
        }
        this.messageListeners.forEach((fn) => fn(msg));
      } catch (e) {
        console.warn('[11:11] Data parse error:', e);
      }
    });

    conn.on('close', () => {
      if (this.dataConns.get(peerId) === conn) {
        this.dataConns.delete(peerId);
      }
    });

    conn.on('error', (err) => {
      console.warn('[11:11] Data conn error:', err);
      if (this.dataConns.get(peerId) === conn) {
        this.dataConns.delete(peerId);
      }
    });
  }

  // ── Ensure a data connection exists ───────────────────────────────────────
  private _ensureDataConn(targetPin: string): DataConnection | null {
    if (!this.peer || !this.isConnected) return null;
    const peerId = `tenten-walkie-${targetPin}`;
    const existing = this.dataConns.get(peerId);
    if (existing && existing.open) return existing;

    // Open a new one
    try {
      const conn = this.peer.connect(peerId, { reliable: true, serialization: 'raw' });
      this._bindDataConn(conn);
      return conn;  // Not open yet — messages will be queued
    } catch (err) {
      console.warn('[11:11] Cannot connect to peer:', targetPin, err);
      return null;
    }
  }

  // ── Send data message to a specific friend ─────────────────────────────────

  sendToFriend(targetPin: string, msg: BroadcastMessage) {
    if (!this.peer) return;
    const peerId = `tenten-walkie-${targetPin}`;
    const existing = this.dataConns.get(peerId);

    if (existing && existing.open) {
      try { existing.send(JSON.stringify(msg)); } catch {}
      return;
    }

    // Queue and open connection
    const queue = this.pendingQueues.get(peerId) || [];
    queue.push(msg);
    this.pendingQueues.set(peerId, queue);
    this._ensureDataConn(targetPin);
  }

  // ── PTT: Start live outbound audio call (preserves active inbound calls!) ─

  callFriend(targetPin: string, stream: MediaStream): MediaConnection | null {
    if (!this.peer || !this.isConnected) {
      console.warn('[11:11] Not connected — cannot call.');
      return null;
    }

    // End any previous outbound call only — keep friend's incoming stream alive!
    this.endOutboundCall();

    const peerId = `tenten-walkie-${targetPin}`;

    try {
      const call = this.peer.call(peerId, stream, {
        sdpTransform: (sdp: string) => {
          return sdp.replace('useinbandfec=1', 'useinbandfec=1; maxaveragebitrate=48000');
        },
      } as any);

      this.outboundCall = call;

      call.on('stream', (_remoteStream) => {
        // Inbound stream arrives on separate friend->me call
      });

      call.on('close', () => {
        if (this.outboundCall === call) {
          this.outboundCall = null;
        }
      });

      call.on('error', (err) => {
        console.warn('[11:11] Outbound call error:', err);
        if (this.outboundCall === call) {
          this.outboundCall = null;
        }
      });

      return call;
    } catch (err) {
      console.warn('[11:11] callFriend failed:', err);
      return null;
    }
  }

  // ── End outbound call ──────────────────────────────────────────────────────

  endOutboundCall() {
    if (this.outboundCall) {
      try { this.outboundCall.close(); } catch {}
      this.outboundCall = null;
    }
  }

  // Compatibility wrapper for full cleanup (e.g. removing friend)
  endCurrentCall() {
    this.endOutboundCall();
  }

  reconnectIfNeeded() {
    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {}
    }
  }

  // ── Pre-warm a data connection ─────────────────────────────────────────────

  connect(targetPin: string) {
    this._ensureDataConn(targetPin);
  }

  // ── Verify / query a live online user over PeerJS/BroadcastChannel ────────
  checkUserExists(targetPin: string, timeoutMs = 2600): Promise<{ exists: boolean; profile?: any }> {
    const cleanPin = targetPin.replace(/\D/g, '').trim();

    return new Promise((resolve) => {
      if (!cleanPin || cleanPin === this.myPin) {
        resolve({ exists: false });
        return;
      }

      const peerId = `tenten-walkie-${cleanPin}`;
      let done = false;

      const finish = (result: { exists: boolean; profile?: any }) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unsubMsg();
        unsubBc();
        if (this.peer) {
          try { this.peer.off('error', onPeerErr); } catch {}
        }
        if (result.profile) {
          saveKnownProfile({ pin: cleanPin, ...result.profile });
        }
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({ exists: false });
      }, timeoutMs);

      const unsubMsg = this.onMessage((msg) => {
        if (msg.type === 'profile-response' && msg.senderPin === cleanPin) {
          finish({ exists: true, profile: msg.profile });
        }
      });

      const unsubBc = walkieBroadcast.subscribe((msg) => {
        if (msg.type === 'profile-response' && msg.senderPin === cleanPin) {
          finish({ exists: true, profile: msg.profile });
        }
      });

      const onPeerErr = (err: any) => {
        if (
          err?.type === 'peer-unavailable' &&
          err?.message?.includes(peerId)
        ) {
          // Don't immediately reject BroadcastChannel tabs on same device; give BC 250ms
          setTimeout(() => finish({ exists: false }), 250);
        }
      };
      if (this.peer) {
        this.peer.on('error', onPeerErr);
      }

      const sendQuery = (conn: DataConnection) => {
        const q: BroadcastMessage = {
          type: 'profile-query',
          senderPin: this.myPin,
          senderName: '',
          targetPin: cleanPin,
          timestamp: Date.now(),
        };
        try { conn.send(JSON.stringify(q)); } catch {}
      };

      const existing = this.dataConns.get(peerId);
      if (existing && existing.open) {
        sendQuery(existing);
        return;
      }

      if (!this.peer || !this.isConnected) {
        // Still allow BroadcastChannel response for 400ms
        setTimeout(() => finish({ exists: false }), 400);
        return;
      }

      try {
        const conn = this.peer.connect(peerId, { reliable: true, serialization: 'raw' });
        this._bindDataConn(conn);

        conn.on('open', () => {
          sendQuery(conn);
        });

        conn.on('error', () => {
          finish({ exists: false });
        });
      } catch {
        finish({ exists: false });
      }
    });
  }

  // ── Subscriptions ──────────────────────────────────────────────────────────

  onMessage(listener: MessageHandler) {
    this.messageListeners.add(listener);
    return () => { this.messageListeners.delete(listener); };
  }

  onIncomingCall(listener: CallHandler) {
    this.callListeners.add(listener);
    return () => { this.callListeners.delete(listener); };
  }

  onCallEnd(listener: CallEndHandler) {
    this.callEndListeners.add(listener);
    return () => { this.callEndListeners.delete(listener); };
  }

  onConnect(listener: ConnectHandler) {
    this.connectListeners.add(listener);
    return () => { this.connectListeners.delete(listener); };
  }

  // ── Utility ───────────────────────────────────────────────────────────────

  get connected() { return this.isConnected; }

  getActiveCall() { return this.outboundCall; }
}

export const walkieP2P = new WalkieP2P();
