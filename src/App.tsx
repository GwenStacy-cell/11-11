/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Friend, TransmissionLog, BroadcastMessage, UserProfile, FriendRequest, FoundUser } from './types';
import { audioEngine } from './utils/audioEffects';
import { walkieBroadcast } from './utils/broadcast';
import { walkieP2P } from './utils/webrtc';
import { cloudNetwork } from './utils/cloudNetwork';
import { saveKnownProfile } from './utils/knownUsers';
import { backgroundEngine } from './utils/backgroundEngine';
import {
  GoogleUserAccount,
  getSavedGoogleAccount,
  signOutGoogleAccount,
} from './utils/googleAuth';
import { usePWAInstall } from './hooks/usePWAInstall';
import { WalkieTalkieMain } from './components/WalkieTalkieMain';
import { FriendManagerModal } from './components/FriendManagerModal';
import { OnboardingModal } from './components/OnboardingModal';
import { AboutModal } from './components/AboutModal';
import { TransmissionHistoryModal } from './components/TransmissionHistoryModal';
import { ProfileEditModal } from './components/ProfileEditModal';
import { SettingsModal } from './components/SettingsModal';
import { AddLockScreenModal } from './components/AddLockScreenModal';
import { InstallAppModal } from './components/InstallAppModal';
import { QRCodeModal } from './components/QRCodeModal';
import { THEMES, ThemeId } from './data/themes';

const DEFAULT_AVATAR = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80';
const DEFAULT_BANNER = 'linear-gradient(135deg, #1e1b4b 0%, #0f172a 50%, #1e293b 100%)';

export default function App() {
  // Generate or retrieve persistent 4-digit PIN
  const [myPin, setMyPin] = useState(() => {
    const saved = localStorage.getItem('tenten_user_pin');
    if (saved && /^\d{4}$/.test(saved)) return saved;
    const generated = Math.floor(1000 + Math.random() * 9000).toString();
    localStorage.setItem('tenten_user_pin', generated);
    return generated;
  });

  // Onboarding state
  const [isOnboarded, setIsOnboarded] = useState(() => {
    return !!localStorage.getItem('tenten_onboarded');
  });

  // User Profile
  const [userProfile, setUserProfile] = useState<UserProfile>(() => {
    const saved = localStorage.getItem('tenten_user_profile');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return {
          ...parsed,
          noteStatus: parsed.noteStatus?.replace(/âœ¨/g, '').trim() || '11:11 make a wish',
        };
      } catch {
        // fallback
      }
    }
    return {
      name: 'You',
      pin: myPin,
      avatar: DEFAULT_AVATAR,
      banner: DEFAULT_BANNER,
      noteStatus: '11:11 make a wish',
      bio: 'Live on walkie channel 11:11',
      age: 20,
      accentColor: '#818cf8',
      themeId: 'slate',
    };
  });

  // Active Aesthetic Theme
  const [activeThemeId, setActiveThemeId] = useState<ThemeId>(() => {
    const saved = localStorage.getItem('tenten_active_theme') as ThemeId;
    if (saved && THEMES[saved]) return saved;
    return (userProfile.themeId as ThemeId) || 'slate';
  });

  const activeTheme = THEMES[activeThemeId] || THEMES.slate;

  // Cloud network connection indicator & Lock-Screen Standby state
  const [isCloudOnline, setIsCloudOnline] = useState(false);
  const [isStandbyActive, setIsStandbyActive] = useState(false);

  // Restore Gmail into profile state if saved from earlier session
  useEffect(() => {
    const savedGoogle = getSavedGoogleAccount();
    if (savedGoogle?.email && !userProfile.email) {
      setUserProfile((prev) => ({ ...prev, email: savedGoogle.email }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Incoming Audio Gain
  const [volume, setVolume] = useState<number>(() => audioEngine.getIncomingVolume());

  // Friends List
  const [friends, setFriends] = useState<Friend[]>(() => {
    const saved = localStorage.getItem('tenten_friends');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter(
            (f: Friend) =>
              !['f-maya', 'f-leo', 'f-chloe', 'f-alex'].includes(f.id) &&
              !['Maya', 'Leo', 'Chloe', 'Alex'].includes(f.name)
          );
        }
      } catch {
        return [];
      }
    }
    return [];
  });

  // Active Selected Friend
  const [activeFriend, setActiveFriend] = useState<Friend | null>(() => friends[0] || null);

  useEffect(() => {
    if (activeFriend) {
      const latest = friends.find((f) => f.id === activeFriend.id);
      if (!latest) {
        setActiveFriend(friends[0] || null);
      } else if (latest !== activeFriend) {
        setActiveFriend(latest);
      }
    } else if (friends.length > 0) {
      setActiveFriend(friends[0]);
    }
  }, [friends, activeFriend]);

  const [isTransmitting, setIsTransmitting] = useState(false);
  const [isLockedOnAir, setIsLockedOnAir] = useState(false);
  const [isReceiving, setIsReceiving] = useState(false);
  const [incomingSender, setIncomingSender] = useState<string | null>(null);
  const [incomingSenderPin, setIncomingSenderPin] = useState<string | null>(null);
  const [isDnd, setIsDnd] = useState(false);
  const [transmissionDuration, setTransmissionDuration] = useState(0);
  const [screenShake, setScreenShake] = useState(false);

  // Blocked Friends PINs
  const [blockedPins, setBlockedPins] = useState<string[]>(() => {
    const saved = localStorage.getItem('tenten_blocked_pins');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // ignore
      }
    }
    return [];
  });

  useEffect(() => {
    localStorage.setItem('tenten_blocked_pins', JSON.stringify(blockedPins));
  }, [blockedPins]);

  const handleBlockPin = useCallback((pin: string) => {
    setBlockedPins((prev) => (prev.includes(pin) ? prev : [...prev, pin]));
  }, []);

  const handleUnblockPin = useCallback((pin: string) => {
    setBlockedPins((prev) => prev.filter((p) => p !== pin));
  }, []);

  const handleToggleBlockPin = useCallback((pin: string) => {
    setBlockedPins((prev) => (prev.includes(pin) ? prev.filter((p) => p !== pin) : [...prev, pin]));
  }, []);

  // 5-minute mute dictionary: { [pin]: timestampUntilMuted }
  const [mutedUntil, setMutedUntil] = useState<Record<string, number>>({});

  const handleMuteFriend = useCallback((pin: string, minutes: number = 5) => {
    const until = Date.now() + minutes * 60 * 1000;
    setMutedUntil((prev) => ({ ...prev, [pin]: until }));
    audioEngine.stopLiveStream(false);
    setIsReceiving(false);
    setIncomingSender(null);
    setIncomingSenderPin(null);
    audioEngine.playPokeSound();
  }, []);

  const handleMuteCurrentSender = useCallback(() => {
    if (incomingSenderPin) {
      handleMuteFriend(incomingSenderPin, 5);
    } else {
      audioEngine.stopLiveStream(false);
      setIsReceiving(false);
      setIncomingSender(null);
      setIncomingSenderPin(null);
    }
  }, [incomingSenderPin, handleMuteFriend]);

  // Incoming Friend Requests
  const [incomingRequests, setIncomingRequests] = useState<FriendRequest[]>(() => {
    const saved = localStorage.getItem('tenten_friend_requests');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      } catch {}
    }
    return [];
  });

  useEffect(() => {
    localStorage.setItem('tenten_friend_requests', JSON.stringify(incomingRequests));
  }, [incomingRequests]);

  // Dynamic state refs for async listeners & PTT race guards
  const blockedPinsRef = useRef(blockedPins);
  blockedPinsRef.current = blockedPins;

  const mutedUntilRef = useRef(mutedUntil);
  mutedUntilRef.current = mutedUntil;

  const friendsRef = useRef(friends);
  friendsRef.current = friends;

  const activeFriendRef = useRef(activeFriend);
  activeFriendRef.current = activeFriend;

  const isDndRef = useRef(isDnd);
  isDndRef.current = isDnd;

  const userProfileRef = useRef(userProfile);
  userProfileRef.current = userProfile;

  const isPttPressedRef = useRef(false);
  const isLockedRef = useRef(false);
  isLockedRef.current = isLockedOnAir;

  const currentTxIdRef = useRef<string>('');
  const txStartTsRef = useRef<number>(0);
  const webrtcActiveFromPinRef = useRef<string | null>(null);
  const activeIncomingTxByPinRef = useRef<Map<string, { txId: string; heardLive: boolean }>>(new Map());
  const lastLiveHeardEndByPinRef = useRef<Map<string, number>>(new Map());
  const rxWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // ── Standby Keep-Alive + Service Worker Wakeup Listeners ─────────────────

  const handleToggleStandby = useCallback(async () => {
    if (isStandbyActive) {
      backgroundEngine.disableStandby();
      setIsStandbyActive(false);
    } else {
      audioEngine.unlockAudio();
      const ok = await backgroundEngine.enableStandby(() => setIsStandbyActive(false));
      setIsStandbyActive(ok);
    }
  }, [isStandbyActive]);

  useEffect(() => {
    const onWake = () => {
      if (document.visibilityState === 'visible') {
        cloudNetwork.reconnectIfNeeded();
        walkieP2P.reconnectIfNeeded();
        if (isStandbyActive) {
          backgroundEngine.requestWakeLock();
        }
      }
    };
    const onOnline = () => {
      cloudNetwork.reconnectIfNeeded();
      walkieP2P.reconnectIfNeeded();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onOnline);
    };
  }, [isStandbyActive]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data) return;
      if (data.type === 'sw-mute-5m' && data.pin) {
        handleMuteFriend(data.pin, 5);
      } else if (data.type === 'sw-open-speaker' && data.pin) {
        const match = friendsRef.current.find((f) => f.pin === data.pin);
        if (match) setActiveFriend(match);
        audioEngine.unlockAudio();
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, [handleMuteFriend]);

  // ── Google / Gmail Login, Cloud Account Sync & Onboarding Handlers ───────

  const restoreFriendsByPins = useCallback(async (pins: string[]) => {
    const cleanPins = pins.filter((p) => /^\d{4}$/.test(p) && p !== myPin);
    if (cleanPins.length === 0) return;

    const existingSet = new Set(friendsRef.current.map((f) => f.pin));
    const missingPins = cleanPins.filter((p) => !existingSet.has(p));
    if (missingPins.length === 0) return;

    const results = await Promise.all(
      missingPins.map((pin) => cloudNetwork.lookupProfile(pin, 1800))
    );
    const recovered: Friend[] = [];
    results.forEach((found, idx) => {
      const p = missingPins[idx];
      recovered.push({
        id: 'f-' + p,
        name: found?.name || `User #${p}`,
        realName: found?.name || `User #${p}`,
        pin: p,
        avatar: found?.avatar || DEFAULT_AVATAR,
        banner: found?.banner,
        noteStatus: found?.noteStatus,
        bio: found?.bio,
        age: found?.age,
        statusText: found?.noteStatus || `Connected on 11:11 (#${p})`,
        onlineStatus: found?.online ? 'online' : 'offline',
        lastActive: found?.online ? 'Online now' : 'Synced via Gmail',
        accentColor: found?.accentColor || '#818cf8',
        isPending: false,
      });
    });

    if (recovered.length > 0) {
      setFriends((prev) => {
        const seen = new Set(prev.map((f) => f.pin));
        const merged = [...prev, ...recovered.filter((r) => !seen.has(r.pin))];
        localStorage.setItem('tenten_friends', JSON.stringify(merged));
        return merged;
      });
    }
  }, [myPin]);

  const handleGoogleOnboardingLogin = useCallback(
    async (account: GoogleUserAccount) => {
      const existingAcc = await cloudNetwork.lookupAccountByEmail(account.email, 2200);
      if (existingAcc && existingAcc.pin) {
        const restoredPin = existingAcc.pin;
        localStorage.setItem('tenten_user_pin', restoredPin);
        localStorage.setItem('tenten_pin_verified', '1');
        setMyPin(restoredPin);

        const restoredProfile: Partial<UserProfile> = {
          pin: restoredPin,
          email: account.email,
          name: existingAcc.name || account.name,
          avatar: existingAcc.avatar || account.picture || DEFAULT_AVATAR,
          banner: existingAcc.banner || DEFAULT_BANNER,
          noteStatus: existingAcc.noteStatus || '11:11 make a wish',
          bio: existingAcc.bio || `Hey, I'm ${existingAcc.name || account.name}!`,
          age: existingAcc.age || 20,
          accentColor: existingAcc.accentColor || '#818cf8',
          themeId: existingAcc.themeId || 'slate',
        };

        if (existingAcc.friendPins && existingAcc.friendPins.length > 0) {
          restoreFriendsByPins(existingAcc.friendPins);
        }

        return { restored: true, restoredPin, restoredProfile };
      }
      return { restored: false };
    },
    [restoreFriendsByPins]
  );

  const handleGoogleSettingsLogin = useCallback(
    async (account: GoogleUserAccount) => {
      const existingAcc = await cloudNetwork.lookupAccountByEmail(account.email, 2200);
      if (existingAcc && existingAcc.pin && existingAcc.pin !== myPin) {
        // Restore saved friends and adopt cloud account PIN or sync under existing PIN
        if (existingAcc.friendPins && existingAcc.friendPins.length > 0) {
          restoreFriendsByPins(existingAcc.friendPins);
        }
      }

      const updated: UserProfile = {
        ...userProfileRef.current,
        email: account.email,
        avatar:
          userProfileRef.current.avatar === DEFAULT_AVATAR && account.picture
            ? account.picture
            : userProfileRef.current.avatar,
      };
      setUserProfile(updated);
      localStorage.setItem('tenten_user_profile', JSON.stringify(updated));
      cloudNetwork.publishGmailAccount(
        account.email,
        myPin,
        updated,
        friendsRef.current.map((f) => f.pin)
      );
    },
    [myPin, restoreFriendsByPins]
  );

  const handleGoogleLogout = useCallback(() => {
    signOutGoogleAccount();
    setUserProfile((prev) => {
      const next = { ...prev };
      delete next.email;
      localStorage.setItem('tenten_user_profile', JSON.stringify(next));
      return next;
    });
  }, []);

  // Keep Gmail cloud backup in sync whenever friends/profile updates
  useEffect(() => {
    if (!isOnboarded || !userProfile.email) return;
    cloudNetwork.publishGmailAccount(
      userProfile.email,
      myPin,
      userProfile,
      friends.map((f) => f.pin)
    );
  }, [isOnboarded, myPin, userProfile, friends]);

  const handleCompleteOnboarding = (profileData: Partial<UserProfile>) => {
    const activePin = profileData.pin && /^\d{4}$/.test(profileData.pin) ? profileData.pin : myPin;
    if (activePin !== myPin) {
      localStorage.setItem('tenten_user_pin', activePin);
      setMyPin(activePin);
    }

    const completeProfile: UserProfile = {
      ...userProfile,
      ...profileData,
      pin: activePin,
    };
    setUserProfile(completeProfile);
    localStorage.setItem('tenten_user_profile', JSON.stringify(completeProfile));
    localStorage.setItem('tenten_onboarded', 'true');
    setIsOnboarded(true);

    cloudNetwork.init(activePin, completeProfile);
    if (completeProfile.email) {
      cloudNetwork.publishGmailAccount(
        completeProfile.email,
        activePin,
        completeProfile,
        friendsRef.current.map((f) => f.pin)
      );
    } else {
      cloudNetwork.publishProfile(activePin, completeProfile);
    }
    walkieP2P.init(activePin);
    audioEngine.playRogerBeep();
  };

  const handleSaveProfile = (newProfile: UserProfile) => {
    setUserProfile(newProfile);
    if (newProfile.themeId && THEMES[newProfile.themeId as ThemeId]) {
      setActiveThemeId(newProfile.themeId as ThemeId);
      localStorage.setItem('tenten_active_theme', newProfile.themeId);
    }

    if (newProfile.email) {
      cloudNetwork.publishGmailAccount(
        newProfile.email,
        myPin,
        newProfile,
        friends.map((f) => f.pin)
      );
    } else {
      cloudNetwork.publishProfile(myPin, newProfile);
    }

    const updateMsg: BroadcastMessage = {
      type: 'profile-update',
      senderPin: myPin,
      senderName: newProfile.name,
      profile: {
        name: newProfile.name,
        email: newProfile.email,
        avatar: newProfile.avatar,
        banner: newProfile.banner,
        noteStatus: newProfile.noteStatus,
        bio: newProfile.bio,
        age: newProfile.age,
        accentColor: newProfile.accentColor,
      },
      timestamp: Date.now(),
    };
    walkieBroadcast.send(updateMsg);
    friends.forEach((f) => {
      walkieP2P.sendToFriend(f.pin, updateMsg);
      cloudNetwork.sendMessage(f.pin, updateMsg);
    });
  };

  const handleSelectTheme = (themeId: ThemeId) => {
    setActiveThemeId(themeId);
    localStorage.setItem('tenten_active_theme', themeId);
    const th = THEMES[themeId];
    if (th) {
      setUserProfile((prev) => ({
        ...prev,
        themeId,
        accentColor: th.primary,
      }));
    }
  };

  // ── Cloud Network + P2P Lifecycle ────────────────────────────────────────

  useEffect(() => {
    const unsubStatus = cloudNetwork.onStatusChange((ok) => {
      setIsCloudOnline(ok);
    });

    cloudNetwork.init(myPin, isOnboarded ? userProfileRef.current : undefined);

    if (isOnboarded) {
      walkieP2P.init(myPin);
    }

    return () => {
      unsubStatus();
    };
  }, [myPin, isOnboarded]);

  // Verify unused 4-digit PIN during fresh onboarding so two real users don't collide
  useEffect(() => {
    if (isOnboarded || localStorage.getItem('tenten_pin_verified')) return;

    let cancelled = false;
    const verifyPin = async () => {
      for (let attempt = 0; attempt < 5 && !cancelled; attempt++) {
        const candidate = attempt === 0 ? myPin : Math.floor(1000 + Math.random() * 9000).toString();
        const taken = await cloudNetwork.isPinTaken(candidate);
        if (cancelled) return;
        if (!taken) {
          if (candidate !== myPin) {
            localStorage.setItem('tenten_user_pin', candidate);
            setMyPin(candidate);
          }
          localStorage.setItem('tenten_pin_verified', '1');
          return;
        }
      }
    };

    const t = setTimeout(verifyPin, 600);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [isOnboarded, myPin]);

  // Watch friends' real-time presence & profile updates in cloud directory
  useEffect(() => {
    const pins = friends.map((f) => f.pin);
    cloudNetwork.watchFriends(pins);
  }, [friends]);

  // Pre-warm WebRTC connections when friends exist
  useEffect(() => {
    if (!isOnboarded || friends.length === 0) return;
    const t = setTimeout(() => {
      friends.forEach((f) => {
        if (!f.isPending) walkieP2P.connect(f.pin);
      });
    }, 1800);
    return () => clearTimeout(t);
  }, [isOnboarded, friends.length]);

  // Subscribe to live presence + profile updates from Cloud Network
  useEffect(() => {
    const unsubPresence = cloudNetwork.onPresence((pin, online, lastSeen) => {
      setFriends((prev) => {
        const hasMatch = prev.some((f) => f.pin === pin);
        if (!hasMatch) return prev;
        return prev.map((f) => {
          if (f.pin !== pin) return f;
          const nextStatus = online ? 'online' : 'offline';
          const nextActive = online
            ? 'Online now'
            : lastSeen
            ? `Last seen ${new Date(lastSeen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
            : 'Offline';
          if (f.onlineStatus === nextStatus && f.lastActive === nextActive) return f;
          return { ...f, onlineStatus: nextStatus, lastActive: nextActive };
        });
      });
    });

    const unsubProfile = cloudNetwork.onProfileUpdate((found) => {
      setFriends((prev) => {
        const hasMatch = prev.some((f) => f.pin === found.pin);
        if (!hasMatch) return prev;
        return prev.map((f) => {
          if (f.pin !== found.pin) return f;
          const keepNickname = f.realName && f.name !== f.realName && !f.name.startsWith('PIN #') && !f.name.startsWith('User #');
          return {
            ...f,
            name: keepNickname ? f.name : found.name,
            realName: found.name,
            avatar: found.avatar || f.avatar,
            banner: found.banner || f.banner,
            noteStatus: found.noteStatus ?? f.noteStatus,
            bio: found.bio ?? f.bio,
            age: found.age ?? f.age,
            accentColor: found.accentColor || f.accentColor,
            statusText: found.noteStatus || f.statusText,
          };
        });
      });
    });

    return () => {
      unsubPresence();
      unsubProfile();
    };
  }, []);

  // Save profile and friends to localStorage
  useEffect(() => {
    localStorage.setItem('tenten_user_profile', JSON.stringify(userProfile));
  }, [userProfile]);

  useEffect(() => {
    localStorage.setItem('tenten_friends', JSON.stringify(friends));
  }, [friends]);

  // ── Real Friend Search (PIN OR Gmail across Cloud + PeerJS + Broadcast) ─

  const handleSearchUser = useCallback(
    async (query: string): Promise<FoundUser | null> => {
      const trimmed = query.trim();

      // Gmail lookup path
      if (trimmed.includes('@')) {
        const cleanEmail = trimmed.toLowerCase();
        if (userProfileRef.current.email && cleanEmail === userProfileRef.current.email.toLowerCase()) {
          return null;
        }
        const acc = await cloudNetwork.lookupAccountByEmail(cleanEmail, 2400);
        if (acc && acc.pin && acc.pin !== myPin) {
          const found: FoundUser = {
            pin: acc.pin,
            email: acc.email || cleanEmail,
            name: acc.name || `User #${acc.pin}`,
            avatar: acc.avatar || DEFAULT_AVATAR,
            banner: acc.banner,
            noteStatus: acc.noteStatus,
            bio: acc.bio,
            age: acc.age,
            accentColor: acc.accentColor,
            online: acc.online,
          };
          saveKnownProfile(found);
          return found;
        }
        return null;
      }

      const cleanPin = trimmed.replace(/\D/g, '').trim();
      if (!cleanPin || cleanPin.length !== 4 || cleanPin === myPin) return null;

      const queryMsg: BroadcastMessage = {
        type: 'profile-query',
        senderPin: myPin,
        senderName: userProfileRef.current.name,
        targetPin: cleanPin,
        timestamp: Date.now(),
      };
      walkieBroadcast.send(queryMsg);

      // Query Cloud retained profile directory and live WebRTC/BroadcastChannel in parallel
      const cloudPromise = cloudNetwork.lookupProfile(cleanPin, 2200);
      const p2pPromise = walkieP2P.checkUserExists(cleanPin, 2200).then((res) => {
        if (res.exists && res.profile) {
          return {
            pin: cleanPin,
            name: res.profile.name || `User #${cleanPin}`,
            avatar: res.profile.avatar || DEFAULT_AVATAR,
            banner: res.profile.banner,
            noteStatus: res.profile.noteStatus,
            bio: res.profile.bio,
            age: res.profile.age,
            accentColor: res.profile.accentColor,
            online: true,
          } as FoundUser;
        }
        return null;
      });

      const firstWinner = await Promise.race([
        p2pPromise.then((u) => (u ? { winner: u } : new Promise<{ winner: FoundUser | null }>((r) => setTimeout(() => r({ winner: null }), 2300)))),
        cloudPromise.then((u) => (u ? { winner: u } : new Promise<{ winner: FoundUser | null }>((r) => setTimeout(() => r({ winner: null }), 2300)))),
      ]);

      if (firstWinner.winner) {
        saveKnownProfile(firstWinner.winner);
        return firstWinner.winner;
      }

      const [cloudRes, p2pRes] = await Promise.all([cloudPromise, p2pPromise]);
      const finalUser = p2pRes || cloudRes;
      if (finalUser) {
        saveKnownProfile(finalUser);
        return finalUser;
      }
      return null;
    },
    [myPin]
  );

  // ── Friend Request Lifecycle ─────────────────────────────────────────────

  const handleSendFriendRequest = useCallback(
    (targetPin: string, previewUser?: FoundUser) => {
      const cleanPin = targetPin.replace(/\D/g, '').trim();
      if (!cleanPin || cleanPin === myPin) return;

      const prof = userProfileRef.current;
      const reqMsg: BroadcastMessage = {
        type: 'friend-request',
        senderPin: myPin,
        senderName: prof.name,
        targetPin: cleanPin,
        profile: {
          name: prof.name,
          avatar: prof.avatar,
          banner: prof.banner,
          noteStatus: prof.noteStatus,
          bio: prof.bio,
          age: prof.age,
          accentColor: prof.accentColor,
        },
        timestamp: Date.now(),
      };

      walkieBroadcast.send(reqMsg);
      walkieP2P.sendToFriend(cleanPin, reqMsg);
      cloudNetwork.sendFriendRequest(cleanPin, reqMsg);

      const displayName = previewUser?.name || `User #${cleanPin}`;

      setFriends((prev) => {
        const existing = prev.find((f) => f.pin === cleanPin);
        if (existing) {
          const refreshed: Friend = {
            ...existing,
            name: previewUser?.name && existing.name.startsWith('User #') ? previewUser.name : existing.name,
            realName: previewUser?.name || existing.realName,
            avatar: previewUser?.avatar || existing.avatar,
            banner: previewUser?.banner || existing.banner,
            statusText: existing.isPending ? 'Request sent - waiting for accept...' : existing.statusText,
            lastActive: 'Requested',
          };
          const updated = prev.map((f) => (f.pin === cleanPin ? refreshed : f));
          localStorage.setItem('tenten_friends', JSON.stringify(updated));
          return updated;
        }

        const pendingFriend: Friend = {
          id: 'f-' + cleanPin,
          name: displayName,
          realName: displayName,
          pin: cleanPin,
          avatar: previewUser?.avatar || DEFAULT_AVATAR,
          banner: previewUser?.banner,
          noteStatus: previewUser?.noteStatus,
          bio: previewUser?.bio,
          age: previewUser?.age,
          statusText: 'Friend request sent - waiting for accept...',
          onlineStatus: previewUser?.online ? 'online' : 'offline',
          lastActive: 'Requested',
          accentColor: previewUser?.accentColor || '#818cf8',
          isPending: true,
        };
        const updated = [pendingFriend, ...prev];
        localStorage.setItem('tenten_friends', JSON.stringify(updated));
        return updated;
      });
    },
    [myPin]
  );

  const handleRefreshFriend = useCallback(
    (pin: string) => {
      const friendObj = friendsRef.current.find((f) => f.pin === pin);
      const prof = userProfileRef.current;

      if (friendObj?.isPending) {
        const reqMsg: BroadcastMessage = {
          type: 'friend-request',
          senderPin: myPin,
          senderName: prof.name,
          targetPin: pin,
          profile: {
            name: prof.name,
            avatar: prof.avatar,
            banner: prof.banner,
            noteStatus: prof.noteStatus,
            bio: prof.bio,
            age: prof.age,
            accentColor: prof.accentColor,
          },
          timestamp: Date.now(),
        };
        walkieBroadcast.send(reqMsg);
        walkieP2P.sendToFriend(pin, reqMsg);
        cloudNetwork.sendFriendRequest(pin, reqMsg);
      } else {
        walkieP2P.connect(pin);
        cloudNetwork.lookupProfile(pin, 1500).then((found) => {
          if (found) {
            setFriends((prev) =>
              prev.map((f) =>
                f.pin === pin
                  ? {
                      ...f,
                      avatar: found.avatar || f.avatar,
                      banner: found.banner || f.banner,
                      noteStatus: found.noteStatus ?? f.noteStatus,
                      bio: found.bio ?? f.bio,
                      age: found.age ?? f.age,
                      onlineStatus: found.online ? 'online' : f.onlineStatus,
                      lastActive: found.online ? 'Online now' : f.lastActive,
                    }
                  : f
              )
            );
          }
        });
      }

      audioEngine.playRogerBeep();
    },
    [myPin]
  );

  const handleAcceptFriendRequest = useCallback(
    (req: FriendRequest) => {
      const confirmedFriend: Friend = {
        id: 'f-' + req.pin,
        name: req.name,
        realName: req.name,
        pin: req.pin,
        avatar: req.avatar || DEFAULT_AVATAR,
        banner: req.banner,
        noteStatus: req.noteStatus,
        bio: req.bio,
        age: req.age,
        statusText: req.noteStatus || `Connected on 11:11 (#${req.pin})`,
        onlineStatus: cloudNetwork.isFriendOnline(req.pin) ? 'online' : 'online',
        lastActive: 'Online now',
        accentColor: req.accentColor || '#818cf8',
        isPending: false,
      };

      setFriends((prev) => {
        const filtered = prev.filter((f) => f.pin !== req.pin);
        const updated = [confirmedFriend, ...filtered];
        localStorage.setItem('tenten_friends', JSON.stringify(updated));
        return updated;
      });

      setActiveFriend(confirmedFriend);
      setIncomingRequests((prev) => prev.filter((r) => r.pin !== req.pin));
      cloudNetwork.clearIncomingRequest(req.pin);

      const prof = userProfileRef.current;
      const acceptMsg: BroadcastMessage = {
        type: 'friend-accept',
        senderPin: myPin,
        senderName: prof.name,
        targetPin: req.pin,
        profile: {
          name: prof.name,
          avatar: prof.avatar,
          banner: prof.banner,
          noteStatus: prof.noteStatus,
          bio: prof.bio,
          age: prof.age,
          accentColor: prof.accentColor,
        },
        timestamp: Date.now(),
      };
      walkieBroadcast.send(acceptMsg);
      walkieP2P.sendToFriend(req.pin, acceptMsg);
      cloudNetwork.sendFriendReply(req.pin, acceptMsg);
      walkieP2P.connect(req.pin);

      audioEngine.playPokeSound();
    },
    [myPin]
  );

  const handleDeclineFriendRequest = useCallback(
    (pin: string) => {
      setIncomingRequests((prev) => prev.filter((r) => r.pin !== pin));
      cloudNetwork.clearIncomingRequest(pin);

      const declineMsg: BroadcastMessage = {
        type: 'friend-decline',
        senderPin: myPin,
        senderName: userProfileRef.current.name,
        targetPin: pin,
        timestamp: Date.now(),
      };
      walkieBroadcast.send(declineMsg);
      walkieP2P.sendToFriend(pin, declineMsg);
      cloudNetwork.sendFriendReply(pin, declineMsg);
    },
    [myPin]
  );

  const handleRenameFriend = useCallback((id: string, newNickname: string) => {
    setFriends((prev) => {
      const updated = prev.map((f) => {
        if (f.id === id) {
          const finalName = newNickname.trim() || f.realName || f.name;
          return { ...f, name: finalName };
        }
        return f;
      });
      localStorage.setItem('tenten_friends', JSON.stringify(updated));
      return updated;
    });
  }, []);

  // ── Audio Unlock & Notifications Setup ───────────────────────────────────

  useEffect(() => {
    const handleFirstUserGesture = () => {
      audioEngine.unlockAudio();
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      window.removeEventListener('click', handleFirstUserGesture);
      window.removeEventListener('touchstart', handleFirstUserGesture);
    };
    window.addEventListener('click', handleFirstUserGesture, { passive: true });
    window.addEventListener('touchstart', handleFirstUserGesture, { passive: true });
    return () => {
      window.removeEventListener('click', handleFirstUserGesture);
      window.removeEventListener('touchstart', handleFirstUserGesture);
    };
  }, []);

  const showSystemNotification = useCallback(
    async (title: string, body: string, tag: string, icon?: string, onTap?: () => void) => {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;

      // Prefer Service Worker registration notification on mobile Chrome / Android PWAs
      if ('serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) {
            await reg.showNotification(title, {
              body,
              tag,
              icon: icon || '/pwa-192x192.png',
              badge: '/pwa-192x192.png',
            });
            return;
          }
        } catch {
          // Fall through to window Notification
        }
      }

      try {
        const notif = new Notification(title, {
          body,
          tag,
          icon: icon || '/pwa-192x192.png',
        });
        if (onTap) {
          notif.onclick = () => {
            window.focus();
            onTap();
            notif.close();
          };
        }
      } catch {
        // Ignore if blocked by environment
      }
    },
    []
  );

  // Show speaker notification (Lock Screen MediaSession + OS Notification)
  const showSpeakerNotification = useCallback(
    (senderName: string, senderPin: string) => {
      if ('mediaSession' in navigator) {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: `${senderName} is speaking live...`,
            artist: '11:11 Walkie-Talkie',
            album: 'Tap pause to mute for 5 mins',
            artwork: [
              { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
              { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
            ],
          });
          navigator.mediaSession.playbackState = 'playing';
          navigator.mediaSession.setActionHandler('pause', () => {
            handleMuteFriend(senderPin, 5);
          });
          navigator.mediaSession.setActionHandler('stop', () => {
            handleMuteFriend(senderPin, 5);
          });
        } catch {
          // ignore
        }
      }

      showSystemNotification(
        `${senderName} is speaking...`,
        'Hold PTT to reply or tap to mute for 5 mins',
        'tenten-speaking',
        '/pwa-192x192.png',
        () => handleMuteFriend(senderPin, 5)
      );
    },
    [handleMuteFriend, showSystemNotification]
  );

  // Modals
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isLockScreenGuideOpen, setIsLockScreenGuideOpen] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [isFriendManagerOpen, setIsFriendManagerOpen] = useState(false);
  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isProfileEditOpen, setIsProfileEditOpen] = useState(false);
  const [isQrModalOpen, setIsQrModalOpen] = useState(false);
  const [qrTargetFriend, setQrTargetFriend] = useState<{ name: string; pin: string } | null>(null);
  const [qrInitialTab, setQrInitialTab] = useState<'my-code' | 'scanner'>('my-code');

  const { isInstallable, install } = usePWAInstall();

  const handleOpenQrCode = (target?: { name: string; pin: string }, tab: 'my-code' | 'scanner' = 'my-code') => {
    setQrTargetFriend(target || null);
    setQrInitialTab(tab);
    setIsQrModalOpen(true);
  };

  // Transmission logs
  const [logs, setLogs] = useState<TransmissionLog[]>([]);

  const handleVolumeChange = (newVol: number) => {
    setVolume(newVol);
    audioEngine.setIncomingVolume(newVol);
  };

  // Request Microphone
  const requestMicAccess = useCallback(async () => {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return null;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;
      return stream;
    } catch (err) {
      console.warn('Microphone permission not granted:', err);
      return null;
    }
  }, []);

  const triggerScreenShake = () => {
    setScreenShake(true);
    if ('vibrate' in navigator) {
      navigator.vibrate([100, 50, 100]);
    }
    setTimeout(() => setScreenShake(false), 500);
  };

  const handleShareApp = () => {
    const shareData = {
      title: '11:11 Live Walkie-Talkie',
      text: `Talk with me live on 11:11 Walkie! Search my PIN #${myPin} to connect!`,
      url: window.location.href,
    };
    if (navigator.share && navigator.canShare && navigator.canShare(shareData)) {
      navigator.share(shareData).catch(() => {});
    } else {
      navigator.clipboard?.writeText(
        `Join me on 11:11 Live Walkie-Talkie! Search my PIN #${myPin} at ${window.location.href}`
      );
      alert(`Link & PIN #${myPin} copied to clipboard! Share it with your friends.`);
      audioEngine.playPokeSound();
    }
  };

  const handleClearData = () => {
    localStorage.removeItem('tenten_friends');
    setFriends([]);
    setActiveFriend(null);
    setLogs([]);
    audioEngine.playPokeSound();
  };

  // Receiver UI safety watchdog so UI never sticks if peer disconnects mid-PTT
  const bumpRxWatchdog = useCallback(() => {
    if (rxWatchdogRef.current) clearTimeout(rxWatchdogRef.current);
    rxWatchdogRef.current = setTimeout(() => {
      audioEngine.stopLiveStream(false);
      webrtcActiveFromPinRef.current = null;
      setIsReceiving(false);
      setIncomingSender(null);
      setIncomingSenderPin(null);
    }, 10000);
  }, []);

  const clearRxState = useCallback((playBeep = true) => {
    if (rxWatchdogRef.current) {
      clearTimeout(rxWatchdogRef.current);
      rxWatchdogRef.current = null;
    }
    audioEngine.stopLiveStream(playBeep);
    webrtcActiveFromPinRef.current = null;
    setIsReceiving(false);
    setIncomingSender(null);
    setIncomingSenderPin(null);
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = 'none'; } catch {}
    }
  }, []);

  // Deduplicate incoming message deliveries across P2P + Cloud + Broadcast
  const seenMsgKeysRef = useRef<Set<string>>(new Set());

  // Central Incoming Message Handler (BroadcastChannel + WebRTC + CloudNetwork)
  const handleIncomingMessage = useCallback(
    (msg: BroadcastMessage) => {
      if (msg.senderPin === myPin) return;
      if (msg.targetPin && msg.targetPin !== myPin) return;

      // Discard messages from blocked or muted contacts
      if (blockedPinsRef.current.includes(msg.senderPin)) return;
      if ((mutedUntilRef.current[msg.senderPin] || 0) > Date.now()) return;

      // Deduplicate identical messages except live sequential audio chunks
      if (msg.type !== 'audio-chunk') {
        const key = `${msg.type}:${msg.senderPin}:${msg.timestamp}:${msg.txId || ''}`;
        if (seenMsgKeysRef.current.has(key)) return;
        seenMsgKeysRef.current.add(key);
        if (seenMsgKeysRef.current.size > 300) {
          const first = seenMsgKeysRef.current.values().next().value;
          if (first) seenMsgKeysRef.current.delete(first);
        }
      }

      const knownFriend = friendsRef.current.find((f) => f.pin === msg.senderPin);
      const displaySenderName = knownFriend ? knownFriend.name : msg.senderName || `User #${msg.senderPin}`;

      if (msg.type === 'ptt-start') {
        activeIncomingTxByPinRef.current.set(msg.senderPin, {
          txId: msg.txId || `${msg.senderPin}-${msg.timestamp}`,
          heardLive: false,
        });
        if (!isDndRef.current) {
          setIsReceiving(true);
          setIncomingSender(displaySenderName);
          setIncomingSenderPin(msg.senderPin);
          audioEngine.playPttStart();
          bumpRxWatchdog();
          showSpeakerNotification(displaySenderName, msg.senderPin);
        }
      } else if (msg.type === 'audio-chunk' && msg.audioData) {
        if (isDndRef.current) return;
        setIsReceiving(true);
        setIncomingSender(displaySenderName);
        setIncomingSenderPin(msg.senderPin);
        bumpRxWatchdog();

        // Only play Cloud PCM chunk if WebRTC live MediaStream is NOT active for this peer
        if (webrtcActiveFromPinRef.current !== msg.senderPin) {
          const prev = activeIncomingTxByPinRef.current.get(msg.senderPin);
          activeIncomingTxByPinRef.current.set(msg.senderPin, {
            txId: msg.txId || prev?.txId || `${msg.senderPin}-${msg.timestamp}`,
            heardLive: true,
          });
          lastLiveHeardEndByPinRef.current.set(msg.senderPin, Date.now());
          audioEngine.playPcmChunk(msg.audioData);
        }
      } else if (msg.type === 'ptt-stop') {
        lastLiveHeardEndByPinRef.current.set(msg.senderPin, Date.now());
        clearRxState(!isDndRef.current);
      } else if (msg.type === 'voice-message' && msg.audioData) {
        const txEntry = activeIncomingTxByPinRef.current.get(msg.senderPin);
        const lastLiveTs = lastLiveHeardEndByPinRef.current.get(msg.senderPin) || 0;
        const alreadyHeardLive = Boolean(
          (txEntry && (!msg.txId || txEntry.txId === msg.txId) && txEntry.heardLive) ||
            Date.now() - lastLiveTs < 4000
        );
        activeIncomingTxByPinRef.current.delete(msg.senderPin);

        if (!isDndRef.current) {
          if (alreadyHeardLive) {
            // Audio was already heard live in real time — end nicely without double-playing!
            clearRxState(true);
          } else {
            // Missed offline clip or WebRTC+PCM unreachable -> play full recorded voice clip!
            setIsReceiving(true);
            setIncomingSender(displaySenderName);
            setIncomingSenderPin(msg.senderPin);
            bumpRxWatchdog();
            showSpeakerNotification(displaySenderName, msg.senderPin);

            audioEngine.playRecordedVoice(
              msg.audioData,
              'crisp',
              () => {},
              () => clearRxState(false)
            );
          }
        }

        setLogs((prev) => [
          {
            id: 'log-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
            senderName: displaySenderName,
            senderPin: msg.senderPin,
            isSelf: false,
            timestamp: new Date(msg.timestamp || Date.now()),
            durationSec: msg.duration || 2,
            transcript: `Voice transmission from ${displaySenderName}`,
            type: 'voice',
            audioBlobUrl: msg.audioData,
          },
          ...prev,
        ]);
      } else if (msg.type === 'poke') {
        if (!isDndRef.current) {
          audioEngine.playPokeSound();
          triggerScreenShake();
          showSystemNotification(
            `${displaySenderName} nudged you!`,
            'Open 11:11 to talk back live.',
            'tenten-poke',
            knownFriend?.avatar
          );
        }
        setLogs((prev) => [
          {
            id: 'log-' + Date.now(),
            senderName: displaySenderName,
            senderPin: msg.senderPin,
            isSelf: false,
            timestamp: new Date(),
            durationSec: 1,
            transcript: `${displaySenderName} poked you!`,
            type: 'poke',
          },
          ...prev,
        ]);
      } else if (msg.type === 'profile-query') {
        if (msg.targetPin && msg.targetPin !== myPin) return;
        const prof = userProfileRef.current;
        const respMsg: BroadcastMessage = {
          type: 'profile-response',
          senderPin: myPin,
          senderName: prof.name,
          targetPin: msg.senderPin,
          profile: {
            name: prof.name,
            avatar: prof.avatar,
            banner: prof.banner,
            noteStatus: prof.noteStatus,
            bio: prof.bio,
            age: prof.age,
            accentColor: prof.accentColor,
          },
          timestamp: Date.now(),
        };
        walkieBroadcast.send(respMsg);
        walkieP2P.sendToFriend(msg.senderPin, respMsg);
      } else if (msg.type === 'friend-request') {
        const senderProfile = msg.profile;
        const senderName = senderProfile?.name || msg.senderName || `User #${msg.senderPin}`;

        // Already connected/pending friend? Update or confirm cleanly
        const existingFriend = friendsRef.current.find((f) => f.pin === msg.senderPin);
        if (existingFriend) {
          const refreshedFriend: Friend = {
            ...existingFriend,
            name: existingFriend.name === existingFriend.realName || existingFriend.name.startsWith('User #') || existingFriend.name.startsWith('PIN #') ? senderName : existingFriend.name,
            realName: senderName,
            avatar: senderProfile?.avatar || existingFriend.avatar,
            banner: senderProfile?.banner || existingFriend.banner,
            noteStatus: senderProfile?.noteStatus || existingFriend.noteStatus,
            bio: senderProfile?.bio || existingFriend.bio,
            age: senderProfile?.age ?? existingFriend.age,
            accentColor: senderProfile?.accentColor || existingFriend.accentColor,
            statusText: senderProfile?.noteStatus || 'Connected on 11:11',
            onlineStatus: 'online',
            lastActive: 'Online now',
            isPending: false,
          };

          setFriends((prev) => {
            const updated = prev.map((f) => (f.pin === msg.senderPin ? refreshedFriend : f));
            localStorage.setItem('tenten_friends', JSON.stringify(updated));
            return updated;
          });
          cloudNetwork.clearIncomingRequest(msg.senderPin);

          const prof = userProfileRef.current;
          const acceptMsg: BroadcastMessage = {
            type: 'friend-accept',
            senderPin: myPin,
            senderName: prof.name,
            targetPin: msg.senderPin,
            profile: {
              name: prof.name,
              avatar: prof.avatar,
              banner: prof.banner,
              noteStatus: prof.noteStatus,
              bio: prof.bio,
              age: prof.age,
              accentColor: prof.accentColor,
            },
            timestamp: Date.now(),
          };
          walkieBroadcast.send(acceptMsg);
          walkieP2P.sendToFriend(msg.senderPin, acceptMsg);
          cloudNetwork.sendFriendReply(msg.senderPin, acceptMsg);
          audioEngine.playRogerBeep();
          return;
        }

        const newReq: FriendRequest = {
          pin: msg.senderPin,
          name: senderName,
          avatar: senderProfile?.avatar || DEFAULT_AVATAR,
          banner: senderProfile?.banner,
          noteStatus: senderProfile?.noteStatus,
          bio: senderProfile?.bio,
          age: senderProfile?.age,
          accentColor: senderProfile?.accentColor || '#818cf8',
          timestamp: msg.timestamp || Date.now(),
        };

        setIncomingRequests((prev) => [newReq, ...prev.filter((r) => r.pin !== msg.senderPin)]);
        audioEngine.playPokeSound();

        showSystemNotification(
          `Friend Request: ${senderName}`,
          `User #${msg.senderPin} wants to connect with you on 11:11!`,
          'tenten-friend-request',
          newReq.avatar
        );
      } else if (msg.type === 'friend-accept') {
        const friendProfile = msg.profile;
        const friendName = friendProfile?.name || msg.senderName || `User #${msg.senderPin}`;
        const existingFriend = friendsRef.current.find((f) => f.pin === msg.senderPin);

        const newFriend: Friend = {
          id: 'f-' + msg.senderPin,
          name:
            existingFriend &&
            existingFriend.realName &&
            existingFriend.name !== existingFriend.realName &&
            !existingFriend.name.startsWith('User #') &&
            !existingFriend.name.startsWith('PIN #')
              ? existingFriend.name
              : friendName,
          realName: friendName,
          pin: msg.senderPin,
          avatar: friendProfile?.avatar || existingFriend?.avatar || DEFAULT_AVATAR,
          banner: friendProfile?.banner || existingFriend?.banner,
          noteStatus: friendProfile?.noteStatus || existingFriend?.noteStatus,
          bio: friendProfile?.bio || existingFriend?.bio,
          age: friendProfile?.age ?? existingFriend?.age,
          statusText: friendProfile?.noteStatus || `Connected on 11:11 (#${msg.senderPin})`,
          onlineStatus: 'online',
          lastActive: 'Online now',
          accentColor: friendProfile?.accentColor || '#818cf8',
          isPending: false,
        };

        setFriends((prev) => {
          const filtered = prev.filter((f) => f.pin !== msg.senderPin);
          const updated = [newFriend, ...filtered];
          localStorage.setItem('tenten_friends', JSON.stringify(updated));
          return updated;
        });

        setActiveFriend(newFriend);
        walkieP2P.connect(msg.senderPin);
        audioEngine.playPokeSound();

        showSystemNotification(
          `${friendName} accepted your friend request!`,
          'Hold the PTT button to talk live.',
          'tenten-friend-accepted',
          newFriend.avatar
        );
      } else if (msg.type === 'profile-update' && msg.profile) {
        const updatedProfile = msg.profile;
        setFriends((prev) => {
          const updated = prev.map((f) => {
            if (f.pin === msg.senderPin) {
              const keepCustomNickname =
                f.realName && f.name !== f.realName && !f.name.startsWith('User #') && !f.name.startsWith('PIN #');
              return {
                ...f,
                name: keepCustomNickname ? f.name : updatedProfile.name,
                realName: updatedProfile.name,
                avatar: updatedProfile.avatar || f.avatar,
                banner: updatedProfile.banner || f.banner,
                noteStatus: updatedProfile.noteStatus,
                bio: updatedProfile.bio,
                age: updatedProfile.age ?? f.age,
                statusText: updatedProfile.noteStatus || f.statusText,
              };
            }
            return f;
          });
          localStorage.setItem('tenten_friends', JSON.stringify(updated));
          return updated;
        });
      } else if (msg.type === 'friend-decline') {
        setFriends((prev) => {
          const updated = prev.map((f) => {
            if (f.pin === msg.senderPin && f.isPending) {
              return { ...f, statusText: 'Connection request declined' };
            }
            return f;
          });
          localStorage.setItem('tenten_friends', JSON.stringify(updated));
          return updated;
        });
      } else if (msg.type === 'friend-remove') {
        setFriends((prev) => {
          const updated = prev.filter((f) => f.pin !== msg.senderPin);
          localStorage.setItem('tenten_friends', JSON.stringify(updated));
          return updated;
        });
        setIncomingRequests((prev) => {
          const filtered = prev.filter((r) => r.pin !== msg.senderPin);
          localStorage.setItem('tenten_friend_requests', JSON.stringify(filtered));
          return filtered;
        });
        audioEngine.playPokeSound();
      }
    },
    [myPin, bumpRxWatchdog, clearRxState, showSpeakerNotification, showSystemNotification]
  );

  // Subscribe to BroadcastChannel, WebRTC, and CloudNetwork
  useEffect(() => {
    const unsubBroadcast = walkieBroadcast.subscribe(handleIncomingMessage);
    const unsubP2P = walkieP2P.onMessage(handleIncomingMessage);
    const unsubCloud = cloudNetwork.onMessage(handleIncomingMessage);

    // Live WebRTC Audio Stream listener
    const unsubCall = walkieP2P.onIncomingCall((callerPin, remoteStream) => {
      if (blockedPinsRef.current.includes(callerPin)) return;
      if ((mutedUntilRef.current[callerPin] || 0) > Date.now()) return;
      if (isDndRef.current) return;

      const callerObj = friendsRef.current.find((f) => f.pin === callerPin);
      const callerName = callerObj ? callerObj.name : `Friend #${callerPin}`;

      webrtcActiveFromPinRef.current = callerPin;
      const existingTx = activeIncomingTxByPinRef.current.get(callerPin);
      activeIncomingTxByPinRef.current.set(callerPin, {
        txId: existingTx?.txId || `${callerPin}-${Date.now()}`,
        heardLive: true,
      });
      lastLiveHeardEndByPinRef.current.set(callerPin, Date.now());

      setIsReceiving(true);
      setIncomingSender(callerName);
      setIncomingSenderPin(callerPin);
      bumpRxWatchdog();

      audioEngine.playLiveStream(remoteStream, () => {
        showSpeakerNotification(callerName, callerPin);
      });

      const tracks = remoteStream.getAudioTracks();
      if (tracks.length > 0) {
        tracks[0].addEventListener('ended', () => {
          lastLiveHeardEndByPinRef.current.set(callerPin, Date.now());
          clearRxState(true);
        });
      }
    });

    const unsubCallEnd = walkieP2P.onCallEnd((callerPin) => {
      if (callerPin) {
        lastLiveHeardEndByPinRef.current.set(callerPin, Date.now());
      }
      clearRxState(true);
    });

    return () => {
      unsubBroadcast();
      unsubP2P();
      unsubCloud();
      unsubCall();
      unsubCallEnd();
    };
  }, [handleIncomingMessage, bumpRxWatchdog, clearRxState, showSpeakerNotification]);

  // ── PTT Start (Full-Duplex: talk simultaneously while receiving!) ─────────

  const handlePttStart = useCallback(async () => {
    if (isTransmitting) return;
    const friend = activeFriendRef.current;
    if (!friend) return;

    audioEngine.unlockAudio();
    backgroundEngine.requestWakeLock();
    isPttPressedRef.current = true;

    // Acquire or re-enable existing microphone tracks cleanly (0ms warm start!)
    let stream = mediaStreamRef.current;
    if (!stream || stream.getAudioTracks().length === 0 || stream.getAudioTracks().every((t) => t.readyState === 'ended')) {
      stream = await requestMicAccess();
    } else {
      stream.getAudioTracks().forEach((t) => {
        t.enabled = true;
      });
    }

    // Race guard: if user already released finger during initial permission dialog, abort cleanly!
    if (!isPttPressedRef.current && !isLockedRef.current) {
      stream?.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
      return;
    }

    if (!stream) {
      alert('Microphone permission is required to talk! Please allow microphone access in your browser settings.');
      isPttPressedRef.current = false;
      setIsLockedOnAir(false);
      return;
    }

    const txId = `${myPin}-${Date.now()}`;
    currentTxIdRef.current = txId;
    txStartTsRef.current = Date.now();

    audioEngine.playPttStart();
    setIsTransmitting(true);
    setTransmissionDuration(0);

    // 1. Signal friend that we started PTT
    const pttStartMsg: BroadcastMessage = {
      type: 'ptt-start',
      senderPin: myPin,
      senderName: userProfileRef.current.name,
      targetPin: friend.pin,
      txId,
      timestamp: Date.now(),
    };
    walkieBroadcast.send(pttStartMsg);
    walkieP2P.sendToFriend(friend.pin, pttStartMsg);
    cloudNetwork.sendMessage(friend.pin, pttStartMsg);

    // 2. Open direct WebRTC live voice call (preserves friend's inbound call!)
    walkieP2P.callFriend(friend.pin, stream);

    // 3. Stream live 12kHz PCM chunks over Cloud WSS & BroadcastChannel
    let chunkSeq = 0;
    audioEngine.startPcmCapture(stream, (b64Pcm) => {
      chunkSeq++;
      const chunkMsg: BroadcastMessage = {
        type: 'audio-chunk',
        senderPin: myPin,
        senderName: userProfileRef.current.name,
        targetPin: friend.pin,
        txId,
        audioData: b64Pcm,
        duration: chunkSeq,
        timestamp: Date.now(),
      };
      cloudNetwork.sendMessage(friend.pin, chunkMsg);
      walkieBroadcast.send(chunkMsg);
    });

    // 4. Start MediaRecorder for full clip replay & offline delivery
    try {
      audioChunksRef.current = [];
      if (typeof MediaRecorder !== 'undefined') {
        const supported =
          ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) =>
            MediaRecorder.isTypeSupported(m)
          ) || '';
        const recorder = new MediaRecorder(stream, supported ? { mimeType: supported } : undefined);
        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) audioChunksRef.current.push(e.data);
        };
        recorder.start(100);
        mediaRecorderRef.current = recorder;
      }
    } catch (err) {
      console.warn('[11:11] MediaRecorder start failed:', err);
    }

    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      setTransmissionDuration((prev) => prev + 1);
    }, 1000);
  }, [isTransmitting, myPin, requestMicAccess]);

  // ── PTT Stop ─────────────────────────────────────────────────────────────

  const handlePttStop = useCallback(() => {
    isPttPressedRef.current = false;
    if (!isTransmitting && !isLockedOnAir) return;

    audioEngine.stopPcmCapture();
    walkieP2P.endOutboundCall();
    // Mute local mic tracks when idle so zero background noise leaks & restart is instant
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
    }
    audioEngine.playRogerBeep();

    setIsTransmitting(false);
    setIsLockedOnAir(false);

    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    const friend = activeFriendRef.current;
    const duration = txStartTsRef.current
      ? Math.max(1, Math.round((Date.now() - txStartTsRef.current) / 1000))
      : 1;
    const targetLabel = friend ? friend.name : 'Friend';
    const txId = currentTxIdRef.current || `${myPin}-${Date.now()}`;
    const prof = userProfileRef.current;

    const sendStopControl = () => {
      const pttStopMsg: BroadcastMessage = {
        type: 'ptt-stop',
        senderPin: myPin,
        senderName: prof.name,
        targetPin: friend?.pin,
        txId,
        timestamp: Date.now(),
      };
      walkieBroadcast.send(pttStopMsg);
      if (friend) {
        walkieP2P.sendToFriend(friend.pin, pttStopMsg);
        cloudNetwork.sendMessage(friend.pin, pttStopMsg);
      }
    };

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      const recorder = mediaRecorderRef.current;
      recorder.onstop = () => {
        if (audioChunksRef.current.length > 0) {
          const mime = recorder.mimeType || 'audio/webm';
          const audioBlob = new Blob(audioChunksRef.current, { type: mime });
          const localPlayUrl = URL.createObjectURL(audioBlob);

          setLogs((prev) => [
            {
              id: 'log-' + Date.now(),
              senderName: prof.name,
              senderPin: myPin,
              isSelf: true,
              timestamp: new Date(),
              durationSec: duration,
              transcript: `Voice message to ${targetLabel}`,
              type: 'voice',
              audioBlobUrl: localPlayUrl,
            },
            ...prev,
          ]);

          const reader = new FileReader();
          reader.onloadend = () => {
            const base64Audio = reader.result as string;
            const voiceMsg: BroadcastMessage = {
              type: 'voice-message',
              senderPin: myPin,
              senderName: prof.name,
              targetPin: friend?.pin,
              txId,
              audioData: base64Audio,
              duration,
              timestamp: Date.now(),
            };

            if (friend) {
              walkieP2P.sendToFriend(friend.pin, voiceMsg);
              cloudNetwork.sendMessage(friend.pin, voiceMsg);
            }
            walkieBroadcast.send(voiceMsg);
          };
          reader.readAsDataURL(audioBlob);
        } else {
          sendStopControl();
        }
      };
      recorder.stop();
    } else {
      sendStopControl();
      setLogs((prev) => [
        {
          id: 'log-' + Date.now(),
          senderName: prof.name,
          senderPin: myPin,
          isSelf: true,
          timestamp: new Date(),
          durationSec: duration,
          transcript: `Live voice to ${targetLabel}`,
          type: 'voice',
        },
        ...prev,
      ]);
    }
  }, [isTransmitting, isLockedOnAir, myPin]);

  const handleToggleLockOnAir = () => {
    if (isLockedOnAir) {
      setIsLockedOnAir(false);
      isLockedRef.current = false;
      handlePttStop();
    } else {
      setIsLockedOnAir(true);
      isLockedRef.current = true;
      handlePttStart();
    }
  };

  // Send Poke
  const handleSendPoke = () => {
    audioEngine.unlockAudio();
    audioEngine.playPokeSound();
    triggerScreenShake();

    const targetLabel = activeFriend ? activeFriend.name : 'Friend';
    const targetPin = activeFriend ? activeFriend.pin : undefined;
    const prof = userProfileRef.current;

    const pokeMsg: BroadcastMessage = {
      type: 'poke',
      senderPin: myPin,
      senderName: prof.name,
      targetPin,
      timestamp: Date.now(),
    };

    walkieBroadcast.send(pokeMsg);
    if (activeFriend) {
      walkieP2P.sendToFriend(activeFriend.pin, pokeMsg);
      cloudNetwork.sendMessage(activeFriend.pin, pokeMsg);
    }

    setLogs((prev) => [
      {
        id: 'log-' + Date.now(),
        senderName: prof.name,
        senderPin: myPin,
        isSelf: true,
        timestamp: new Date(),
        durationSec: 1,
        transcript: `Poked ${targetLabel}`,
        type: 'poke',
      },
      ...prev,
    ]);
  };

  // Delete / Remove friend
  const handleDeleteFriend = (id: string) => {
    const friendToDelete = friends.find((f) => f.id === id);
    setFriends((prev) => {
      const updated = prev.filter((f) => f.id !== id);
      localStorage.setItem('tenten_friends', JSON.stringify(updated));
      return updated;
    });
    if (activeFriend?.id === id) {
      setActiveFriend(null);
    }
    if (friendToDelete) {
      const removeMsg: BroadcastMessage = {
        type: 'friend-remove',
        senderPin: myPin,
        senderName: userProfileRef.current.name,
        targetPin: friendToDelete.pin,
        timestamp: Date.now(),
      };
      walkieBroadcast.send(removeMsg);
      walkieP2P.sendToFriend(friendToDelete.pin, removeMsg);
      cloudNetwork.sendFriendReply(friendToDelete.pin, removeMsg);

      walkieP2P.endCurrentCall();

      setIncomingRequests((prev) => {
        const filtered = prev.filter((r) => r.pin !== friendToDelete.pin);
        localStorage.setItem('tenten_friend_requests', JSON.stringify(filtered));
        return filtered;
      });
    }
    audioEngine.playPokeSound();
  };

  // Spacebar hotkey + Window blur safety release for manual PTT
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        !e.repeat &&
        !isTransmitting &&
        !isLockedOnAir &&
        activeFriend &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        handlePttStart();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && isTransmitting && !isLockedOnAir) {
        e.preventDefault();
        handlePttStop();
      }
    };

    const handleWindowBlur = () => {
      if (isTransmitting && !isLockedOnAir) {
        handlePttStop();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isTransmitting, isLockedOnAir, activeFriend, handlePttStart, handlePttStop]);

  const currentBlurredAvatar = activeFriend?.banner || activeFriend?.avatar || userProfile.avatar;
  const currentBlurredName = activeFriend ? activeFriend.name : userProfile.name;
  const isAirActive = isTransmitting || isReceiving || isLockedOnAir;

  return (
    <div
      className={`w-full h-[100dvh] min-h-[100dvh] bg-zinc-950 text-zinc-100 flex flex-col justify-between transition-transform relative overflow-hidden select-none ${
        screenShake ? 'animate-shake' : ''
      }`}
    >
      {/* Full-Screen Ambient Avatar / Banner Backdrop */}
      <div
        className={`fixed inset-0 overflow-hidden pointer-events-none z-0 transition-opacity duration-500 ease-out ${
          isAirActive ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <img
          key={currentBlurredAvatar}
          src={currentBlurredAvatar}
          alt={currentBlurredName}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover transition-transform duration-700 ease-out"
          style={{
            filter: 'blur(5px)',
            opacity: 0.85,
            transform: isAirActive ? 'scale(1.08)' : 'scale(1.0)',
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/85 via-zinc-950/30 to-zinc-950/70" />
      </div>

      {/* Main Full-Screen Body */}
      <main className="relative z-10 w-full h-full flex flex-col justify-between overflow-hidden">
        <WalkieTalkieMain
          activeFriend={activeFriend}
          friends={friends}
          onSelectFriend={setActiveFriend}
          isTransmitting={isTransmitting}
          isLockedOnAir={isLockedOnAir}
          isReceiving={isReceiving}
          incomingSender={incomingSender}
          onPttStart={handlePttStart}
          onPttStop={handlePttStop}
          onToggleLockOnAir={handleToggleLockOnAir}
          onSendPoke={handleSendPoke}
          onOpenFriendManager={() => setIsFriendManagerOpen(true)}
          onOpenHistory={() => setIsHistoryOpen(true)}
          onOpenSettings={() => setIsSettingsOpen(true)}
          isDnd={isDnd}
          onToggleDnd={() => {
            setIsDnd(!isDnd);
            audioEngine.playPokeSound();
          }}
          myPin={myPin}
          transmissionDuration={transmissionDuration}
          userProfile={userProfile}
          onOpenProfileEdit={() => setIsProfileEditOpen(true)}
          activeTheme={activeTheme}
          onOpenQrCode={handleOpenQrCode}
          blockedPins={blockedPins}
          onBlockFriend={handleBlockPin}
          onUnblockFriend={handleUnblockPin}
          onMuteCurrentSender={handleMuteCurrentSender}
          onRenameFriend={handleRenameFriend}
          incomingRequests={incomingRequests}
          onAcceptRequest={handleAcceptFriendRequest}
          onDeclineRequest={handleDeclineFriendRequest}
          onDeleteFriend={handleDeleteFriend}
          onRefreshFriend={handleRefreshFriend}
          isCloudOnline={isCloudOnline}
          isStandbyActive={isStandbyActive}
          onToggleStandby={handleToggleStandby}
        />
      </main>

      {/* Onboarding Modal (Gmail Login + Profile Setup) */}
      <OnboardingModal
        isOpen={!isOnboarded}
        onComplete={handleCompleteOnboarding}
        myPin={myPin}
        onGoogleLogin={handleGoogleOnboardingLogin}
      />

      {/* Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        myPin={myPin}
        volume={volume}
        onChangeVolume={handleVolumeChange}
        userProfile={userProfile}
        onSaveProfile={handleSaveProfile}
        onOpenProfileEdit={() => setIsProfileEditOpen(true)}
        activeTheme={activeTheme}
        onSelectTheme={handleSelectTheme}
        onOpenLockScreenGuide={() => setIsLockScreenGuideOpen(true)}
        onClearData={handleClearData}
        onShareApp={handleShareApp}
        blockedPins={blockedPins}
        friends={friends}
        onBlockPin={handleBlockPin}
        onUnblockPin={handleUnblockPin}
        onOpenInstallModal={() => {
          setIsSettingsOpen(false);
          setIsInstallModalOpen(true);
        }}
        onGoogleLogin={handleGoogleSettingsLogin}
        onGoogleLogout={handleGoogleLogout}
        isStandbyActive={isStandbyActive}
        onToggleStandby={handleToggleStandby}
      />

      {/* Direct App Download / Install Modal */}
      <InstallAppModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        myPin={myPin}
      />

      {/* Profile Edit Modal */}
      <ProfileEditModal
        isOpen={isProfileEditOpen}
        onClose={() => setIsProfileEditOpen(false)}
        userProfile={userProfile}
        onSaveProfile={handleSaveProfile}
      />

      {/* Add Lock Screen & PWA Guide Modal */}
      <AddLockScreenModal
        isOpen={isLockScreenGuideOpen}
        onClose={() => setIsLockScreenGuideOpen(false)}
        onTriggerTestAudio={() => audioEngine.playRogerBeep()}
        onInstallPwa={install}
        isInstallable={isInstallable}
      />

      {/* Friend Manager Modal with Real Cloud + P2P Social Search */}
      <FriendManagerModal
        isOpen={isFriendManagerOpen}
        onClose={() => setIsFriendManagerOpen(false)}
        myPin={myPin}
        myEmail={userProfile.email}
        friends={friends}
        onAddFriendByPin={handleSendFriendRequest}
        onSearchUser={handleSearchUser}
        onDeleteFriend={handleDeleteFriend}
        onSelectFriend={setActiveFriend}
        activeFriendId={activeFriend?.id}
        onOpenQrCode={handleOpenQrCode}
        blockedPins={blockedPins}
        onToggleBlockPin={handleToggleBlockPin}
        incomingRequests={incomingRequests}
        onAcceptRequest={handleAcceptFriendRequest}
        onDeclineRequest={handleDeclineFriendRequest}
        onRenameFriend={handleRenameFriend}
      />

      {/* QR Code Modal (Includes Camera Scanner + Gallery Scanner + Share Button) */}
      <QRCodeModal
        isOpen={isQrModalOpen}
        onClose={() => setIsQrModalOpen(false)}
        myPin={myPin}
        userName={userProfile.name}
        onAddFriend={async (_name, pin) => {
          const found = await handleSearchUser(pin);
          handleSendFriendRequest(pin, found || undefined);
        }}
        targetFriend={qrTargetFriend}
        onShareApp={handleShareApp}
        initialTab={qrInitialTab}
      />

      {/* About Modal */}
      <AboutModal
        isOpen={isAboutOpen}
        onClose={() => setIsAboutOpen(false)}
      />

      {/* Transmission History Modal */}
      <TransmissionHistoryModal
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        logs={logs}
        onClearLogs={() => setLogs([])}
      />
    </div>
  );
}
