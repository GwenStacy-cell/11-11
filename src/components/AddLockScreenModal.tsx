import React from 'react';
import { X, Smartphone, Volume2, Share, PlusSquare, Zap } from 'lucide-react';
import { audioEngine } from '../utils/audioEffects';

interface AddLockScreenModalProps {
  isOpen: boolean;
  onClose: () => void;
  onTriggerTestAudio?: () => void;
  onInstallPwa?: () => void;
  isInstallable?: boolean;
}

export const AddLockScreenModal: React.FC<AddLockScreenModalProps> = ({
  isOpen,
  onClose,
  onTriggerTestAudio,
  onInstallPwa,
  isInstallable,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4 animate-in fade-in duration-150">
      <div className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 text-zinc-100 rounded-3xl p-6 shadow-2xl overflow-y-auto max-h-[90vh]">
        
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 font-bold">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">Add as Lock Screen App</h2>
              <p className="text-xs text-zinc-400">Lock screen & home screen walkie setup</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-zinc-800 hover:bg-zinc-700 flex items-center justify-center text-zinc-400 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Install Button if browser supports it */}
        {isInstallable && onInstallPwa && (
          <div className="mt-4 p-4 bg-indigo-950/35 border border-indigo-500/35 rounded-2xl flex items-center justify-between">
            <div>
              <div className="text-xs font-bold text-white">Direct Install Ready</div>
              <div className="text-[10px] text-zinc-400">Install 11:11 directly to your phone</div>
            </div>
            <button
              onClick={() => {
                onInstallPwa();
                onClose();
              }}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs rounded-xl transition-transform active:scale-95 shadow cursor-pointer"
            >
              Install App
            </button>
          </div>
        )}

        {/* Operating System Guides */}
        <div className="mt-4 space-y-4">
          
          {/* iOS Safari Guide */}
          <div className="p-4 bg-zinc-950/70 border border-zinc-800 rounded-2xl">
            <div className="flex items-center gap-2 text-xs font-bold text-white mb-2.5">
              <span className="w-6 h-6 rounded-lg bg-zinc-800 flex items-center justify-center text-indigo-400">
                <Smartphone className="w-3.5 h-3.5" />
              </span>
              <span>iPhone / iPad (iOS Safari)</span>
            </div>

            <ol className="space-y-2 text-xs text-zinc-300">
              <li className="flex items-start gap-2">
                <span className="font-bold text-indigo-400">1.</span>
                <span>Open this link in <strong>Safari</strong> and tap the <strong>Share</strong> button <Share className="w-3.5 h-3.5 inline text-indigo-400" /> at bottom.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-indigo-400">2.</span>
                <span>Scroll down and tap <strong>Add to Home Screen</strong> <PlusSquare className="w-3.5 h-3.5 inline text-emerald-400" />.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-indigo-400">3.</span>
                <span>Tap <strong>Add</strong> in the top right.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-indigo-400">4.</span>
                <span>Enable <strong>Standby</strong> on the main screen so audio stays ready when your phone locks!</span>
              </li>
            </ol>
          </div>

          {/* Android Chrome Guide */}
          <div className="p-4 bg-zinc-950/70 border border-zinc-800 rounded-2xl">
            <div className="flex items-center gap-2 text-xs font-bold text-white mb-2.5">
              <span className="w-6 h-6 rounded-lg bg-zinc-800 flex items-center justify-center text-emerald-400">
                <Smartphone className="w-3.5 h-3.5" />
              </span>
              <span>Android (Chrome / Samsung)</span>
            </div>

            <ol className="space-y-2 text-xs text-zinc-300">
              <li className="flex items-start gap-2">
                <span className="font-bold text-indigo-400">1.</span>
                <span>Tap the browser menu (three dots) in the top right corner.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-indigo-400">2.</span>
                <span>Select <strong>Install app</strong> or <strong>Add to Home screen</strong>.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-bold text-indigo-400">3.</span>
                <span>Enable <strong>Standby</strong> and allow notifications for continuous speaker playback while locked!</span>
              </li>
            </ol>
          </div>

          {/* Test Audio Section */}
          <div className="p-4 bg-zinc-950/70 border border-zinc-800 rounded-2xl">
            <div className="text-xs font-bold text-white mb-1.5 flex items-center gap-1.5">
              <Volume2 className="w-4 h-4 text-indigo-400" />
              <span>Test Speaker & Media Widget</span>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed mb-3">
              Press below to test speakerphone playback and confirm lock-screen audio works on your phone.
            </p>
            <button
              onClick={() => {
                audioEngine.playRogerBeep();
                onTriggerTestAudio?.();
              }}
              className="w-full py-2.5 px-3 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all active:scale-95 border border-zinc-700 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5 text-indigo-400" />
              <span>Test Walkie Audio Signal</span>
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="mt-5 flex justify-end">
          <button
            onClick={onClose}
            className="px-5 py-2 bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
          >
            Got It
          </button>
        </div>
      </div>
    </div>
  );
};
