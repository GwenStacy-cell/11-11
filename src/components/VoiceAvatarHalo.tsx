import React from 'react';
import { AppTheme } from '../types';

interface VoiceAvatarHaloProps {
  isTransmitting: boolean;
  isReceiving: boolean;
  isLockedOnAir: boolean;
  theme: AppTheme;
  volume?: number;
}

export const VoiceAvatarHalo: React.FC<VoiceAvatarHaloProps> = ({
  isTransmitting,
  isReceiving,
  isLockedOnAir,
  theme,
}) => {
  const isActive = isTransmitting || isReceiving || isLockedOnAir;
  if (!isActive) return null;

  const isDual = (isTransmitting || isLockedOnAir) && isReceiving;
  const accentColor = isDual
    ? '#34d399'
    : isTransmitting || isLockedOnAir
    ? theme.primary
    : '#818cf8';

  return (
    <div className="absolute inset-0 pointer-events-none z-0 flex items-center justify-center animate-in fade-in duration-200">
      <div className="relative flex items-center justify-center">
        {/* Expanding Acoustic Wave Rings sized neatly around the 144px / 160px PTT Orb */}
        <div
          className="absolute w-[166px] h-[166px] sm:w-[182px] sm:h-[182px] rounded-full border-2 animate-signal-wave"
          style={{
            borderColor: accentColor,
            boxShadow: `0 0 18px ${accentColor}55`,
          }}
        />
        <div
          className="absolute w-[166px] h-[166px] sm:w-[182px] sm:h-[182px] rounded-full border animate-signal-wave"
          style={{
            borderColor: accentColor,
            animationDelay: '0.6s',
            boxShadow: `0 0 14px ${accentColor}33`,
          }}
        />
        <div
          className="absolute w-[160px] h-[160px] sm:w-[176px] sm:h-[176px] rounded-full border transition-all duration-300"
          style={{
            borderColor: `${accentColor}66`,
            boxShadow: `0 0 28px ${accentColor}40`,
          }}
        />
      </div>
    </div>
  );
};
