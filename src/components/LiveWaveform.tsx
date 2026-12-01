import React from 'react';

interface LiveWaveformProps {
  isActive: boolean;
  color?: string;
}

const BAR_CURVE = [28, 48, 72, 92, 62, 40, 82, 100, 84, 58, 42, 88, 96, 70, 52, 90, 64, 44, 78, 56, 36, 62, 42, 26];

export const LiveWaveform: React.FC<LiveWaveformProps> = ({
  isActive,
  color = '#818cf8',
}) => {
  return (
    <div className="flex items-center justify-center gap-[3px] h-5 w-full px-3 overflow-hidden">
      {BAR_CURVE.map((height, i) => (
        <div
          key={i}
          className={`w-[3px] rounded-full transition-colors duration-200 origin-center ${
            isActive ? 'animate-wave-bar' : ''
          }`}
          style={{
            height: isActive ? `${Math.max(22, height)}%` : '3px',
            backgroundColor: isActive ? color : '#3f3f46',
            opacity: isActive ? 0.92 : 0.4,
            animationDelay: isActive ? `${(i % 7) * 85}ms` : undefined,
          }}
        />
      ))}
    </div>
  );
};
