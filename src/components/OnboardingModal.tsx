import React, { useState, useRef } from 'react';
import { Sparkles, Camera, ArrowRight, Mail, Loader2, CheckCircle2, KeyRound } from 'lucide-react';
import { UserProfile } from '../types';
import { audioEngine } from '../utils/audioEffects';
import { compressImageFile } from '../utils/imageUtils';
import {
  signInWithGooglePopup,
  getGoogleClientId,
  saveCustomGoogleClientId,
  GoogleUserAccount,
} from '../utils/googleAuth';

interface OnboardingModalProps {
  isOpen: boolean;
  onComplete: (profile: Partial<UserProfile>) => void;
  myPin: string;
  onGoogleLogin?: (
    account: GoogleUserAccount
  ) => Promise<{ restored: boolean; restoredProfile?: Partial<UserProfile>; restoredPin?: string }>;
}

const PRESET_AVATARS = [
  'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1539571696357-5a69c17a67c6?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80',
];

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  isOpen,
  onComplete,
  myPin,
  onGoogleLogin,
}) => {
  const [nickname, setNickname] = useState('');
  const [age, setAge] = useState<string>('20');
  const [avatar, setAvatar] = useState(PRESET_AVATARS[0]);
  const [noteStatus, setNoteStatus] = useState('11:11 make a wish');
  const [linkedGmail, setLinkedGmail] = useState<GoogleUserAccount | null>(null);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [showClientIdInput, setShowClientIdInput] = useState(false);
  const [customClientId, setCustomClientId] = useState(() => getGoogleClientId());
  const [errorMsg, setErrorMsg] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, 256, 256, 0.8);
      setAvatar(compressed);
      audioEngine.playPokeSound();
    } catch {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setAvatar(reader.result);
          audioEngine.playPokeSound();
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    const activeClientId = customClientId.trim() || getGoogleClientId();
    if (!activeClientId) {
      setShowClientIdInput(true);
      setErrorMsg('Add VITE_GOOGLE_CLIENT_ID in Vercel env vars (or paste your Google OAuth Client ID below) to enable Gmail login.');
      return;
    }

    if (customClientId.trim()) {
      saveCustomGoogleClientId(customClientId.trim());
    }

    setIsGoogleLoading(true);
    try {
      const account = await signInWithGooglePopup(activeClientId);
      setLinkedGmail(account);
      setNickname((prev) => prev || account.name);
      if (account.picture) {
        setAvatar(account.picture);
      }

      if (onGoogleLogin) {
        const res = await onGoogleLogin(account);
        if (res.restored && res.restoredProfile) {
          setIsGoogleLoading(false);
          audioEngine.playRogerBeep();
          onComplete({
            ...res.restoredProfile,
            email: account.email,
          });
          return;
        }
      }
      audioEngine.playPokeSound();
    } catch (err: any) {
      if (err?.message === 'GOOGLE_CLIENT_ID_MISSING') {
        setShowClientIdInput(true);
        setErrorMsg('Google OAuth Client ID not configured yet. Add VITE_GOOGLE_CLIENT_ID in Vercel or paste below.');
      } else {
        setErrorMsg(err?.message || 'Google sign-in could not complete.');
      }
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNick = nickname.trim();
    if (!cleanNick) {
      setErrorMsg('Please enter your nickname');
      return;
    }
    const parsedAge = parseInt(age, 10);
    if (isNaN(parsedAge) || parsedAge < 10 || parsedAge > 100) {
      setErrorMsg('Please enter a valid age between 10 and 100');
      return;
    }

    audioEngine.playRogerBeep();
    onComplete({
      name: cleanNick,
      email: linkedGmail?.email,
      age: parsedAge,
      avatar,
      noteStatus: noteStatus.trim() || 'Available on 11:11',
      bio: `Hey, I'm ${cleanNick}! Talk with me on 11:11.`,
      banner: 'linear-gradient(135deg, #1e1b4b 0%, #0f172a 50%, #1e293b 100%)',
      accentColor: '#818cf8',
      themeId: 'slate',
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4 animate-in fade-in duration-200">
      <div className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 text-zinc-100 rounded-3xl p-6 shadow-2xl overflow-y-auto max-h-[92vh]">
        
        {/* Subtle Header */}
        <div className="text-center mb-5">
          <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400 mx-auto mb-3 shadow-inner">
            <Sparkles className="w-6 h-6 text-indigo-400" />
          </div>
          <h2 className="text-xl font-extrabold text-white tracking-tight">Welcome to 11:11</h2>
          <p className="text-xs text-zinc-400 mt-1 max-w-xs mx-auto leading-relaxed">
            Sign in with your Gmail or set up your Walkie profile to talk live with friends anytime.
          </p>
        </div>

        {/* Google / Gmail Sign-In Card */}
        <div className="mb-5">
          {linkedGmail ? (
            <div className="p-3 rounded-2xl bg-emerald-950/30 border border-emerald-500/40 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-emerald-300 truncate">
                    Gmail Connected
                  </div>
                  <div className="text-[11px] text-zinc-300 truncate">{linkedGmail.email}</div>
                </div>
              </div>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shrink-0">
                Verified
              </span>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={isGoogleLoading}
                className="w-full py-2.5 px-4 bg-white hover:bg-zinc-100 text-zinc-900 font-bold rounded-2xl text-xs flex items-center justify-center gap-2.5 shadow-md transition-all active:scale-98 cursor-pointer disabled:opacity-60"
              >
                {isGoogleLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-zinc-700" />
                    <span>Connecting with Google...</span>
                  </>
                ) : (
                  <>
                    <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                      />
                    </svg>
                    <span>Continue with Google (Gmail)</span>
                  </>
                )}
              </button>

              {showClientIdInput && (
                <div className="p-3 bg-zinc-950/90 border border-zinc-800 rounded-2xl space-y-2 animate-in fade-in">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-300">
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Google OAuth Client ID (Optional / Admin)</span>
                  </div>
                  <input
                    type="text"
                    value={customClientId}
                    onChange={(e) => setCustomClientId(e.target.value)}
                    placeholder="xxxx.apps.googleusercontent.com"
                    className="w-full px-3 py-1.5 bg-zinc-900 border border-zinc-700 rounded-xl text-[11px] font-mono text-white focus:outline-none focus:border-indigo-500"
                  />
                  <p className="text-[10px] text-zinc-500 leading-snug">
                    For production Vercel deployments, set <code className="text-zinc-300">VITE_GOOGLE_CLIENT_ID</code> in Vercel Environment Variables.
                  </p>
                </div>
              )}
            </div>
          )}

          <div className="relative flex py-3 items-center">
            <div className="flex-grow border-t border-zinc-800" />
            <span className="flex-shrink mx-3 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 flex items-center gap-1">
              <Mail className="w-3 h-3" /> Profile Setup
            </span>
            <div className="flex-grow border-t border-zinc-800" />
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          
          {/* Avatar Selector */}
          <div className="flex flex-col items-center">
            <div className="relative mb-3">
              <img
                src={avatar}
                alt="Selected avatar"
                referrerPolicy="no-referrer"
                className="w-20 h-20 rounded-full object-cover border-2 border-indigo-500/60 shadow-lg"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="absolute bottom-0 right-0 p-1.5 rounded-full bg-zinc-800 hover:bg-zinc-700 text-indigo-300 border border-zinc-700 shadow-md cursor-pointer transition-transform active:scale-95"
                title="Upload from gallery"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
              <input
                type="file"
                ref={fileInputRef}
                accept="image/*"
                className="hidden"
                onChange={handleFileUpload}
              />
            </div>

            {/* Quick Preset Avatars */}
            <div className="flex items-center gap-2">
              {PRESET_AVATARS.map((url, i) => (
                <button
                  type="button"
                  key={i}
                  onClick={() => setAvatar(url)}
                  className={`w-7 h-7 rounded-full overflow-hidden border transition-all cursor-pointer ${
                    avatar === url ? 'ring-2 ring-indigo-400 scale-110 border-white' : 'opacity-60 hover:opacity-100 border-zinc-700'
                  }`}
                >
                  <img src={url} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
            <span className="text-[10px] text-zinc-500 mt-1.5">Tap camera to upload from gallery</span>
          </div>

          {/* Nickname & Age Row */}
          <div className="grid grid-cols-3 gap-2.5 pt-1">
            <div className="col-span-2">
              <label className="text-[11px] font-semibold text-zinc-300 block mb-1">
                Nickname <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                value={nickname}
                onChange={(e) => {
                  setNickname(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="e.g. Alex"
                maxLength={20}
                className="w-full px-3 py-2.5 bg-zinc-950 border border-zinc-700/80 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-indigo-500 placeholder-zinc-500"
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-zinc-300 block mb-1">
                Age <span className="text-rose-400">*</span>
              </label>
              <input
                type="number"
                value={age}
                onChange={(e) => {
                  setAge(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="20"
                min={10}
                max={99}
                className="w-full px-3 py-2.5 bg-zinc-950 border border-zinc-700/80 rounded-xl text-xs font-semibold text-white focus:outline-none focus:border-indigo-500 placeholder-zinc-500 text-center"
              />
            </div>
          </div>

          {/* Status Note */}
          <div>
            <label className="text-[11px] font-semibold text-zinc-300 block mb-1">
              Status Note
            </label>
            <input
              type="text"
              value={noteStatus}
              onChange={(e) => setNoteStatus(e.target.value)}
              placeholder="e.g. 11:11 make a wish"
              maxLength={40}
              className="w-full px-3 py-2.5 bg-zinc-950 border border-zinc-700/80 rounded-xl text-xs font-medium text-white focus:outline-none focus:border-indigo-500 placeholder-zinc-500"
            />
          </div>

          {/* User PIN Notice */}
          <div className="p-3 bg-zinc-950/70 border border-zinc-800 rounded-xl flex items-center justify-between">
            <div className="text-[11px] text-zinc-400">
              Your assigned Walkie PIN:
            </div>
            <span className="font-mono font-bold text-sm text-indigo-400">
              #{myPin}
            </span>
          </div>

          {errorMsg && (
            <div className="p-2.5 bg-rose-950/40 border border-rose-500/30 rounded-xl text-[11px] text-rose-300 font-medium text-center leading-snug">
              {errorMsg}
            </div>
          )}

          {/* Submit Button */}
          <button
            type="submit"
            className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-2xl text-xs flex items-center justify-center gap-2 shadow-lg shadow-indigo-950/40 transition-all active:scale-98 cursor-pointer mt-2"
          >
            <span>Start Talking on 11:11</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <p className="text-[10px] text-zinc-500 text-center mt-4">
          You can link Gmail, edit your profile, or enable Standby Mode anytime in Settings.
        </p>
      </div>
    </div>
  );
};
