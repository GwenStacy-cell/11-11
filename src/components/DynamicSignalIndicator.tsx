import React from 'react';

interface DynamicSignalIndicatorProps {
  isTransmitting: boolean;
  isReceiving: boolean;
  isLockedOnAir: boolean;
}

export const DynamicSignalIndicator: React.FC<DynamicSignalIndicatorProps> = ({
  isTransmitting,
  isReceiving,
  isLockedOnAir,
}) => {
  const activeTx = isTransmitting || isLockedOnAir;
  const activeRx = isReceiving;
  const dualLive = activeTx && activeRx;

  const barHeights = ['h-1.5', 'h-2.5', 'h-3', 'h-3.5'];

  return (
    <div
      className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-zinc-900/90 border border-zinc-800 text-[10px] font-mono select-none"
      title={
        dualLive
          ? 'Dual Full-Duplex Active'
          : activeTx
          ? 'Transmitting Live Audio'
          : activeRx
          ? 'Receiving Live Audio'
          : 'Walkie Channel Ready'
      }
    >
      {/* 4 Tiered Dynamic Signal Bars */}
      <div className="flex items-end gap-[2px] h-3.5">
        {barHeights.map((heightClass, index) => {
          let animClass = 'animate-signal-idle';
          let bgClass = 'bg-emerald-400';

          if (dualLive) {
            animClass = 'animate-signal-tx';
            bgClass = 'bg-emerald-400';
          } else if (activeTx) {
            animClass = 'animate-signal-tx';
            bgClass = 'bg-rose-400';
          } else if (activeRx) {
            animClass = 'animate-signal-rx';
            bgClass = 'bg-indigo-400';
          }

          return (
            <div
              key={index}
              className={`w-[2.5px] rounded-full origin-bottom transition-colors duration-150 ${heightClass} ${bgClass} ${animClass}`}
              style={{
                animationDelay: activeTx
                  ? `${index * 75}ms`
                  : activeRx
                  ? `${index * 110}ms`
                  : `${index * 200}ms`,
              }}
            />
          );
        })}
      </div>

      {/* Dynamic Status Text */}
      <span
        className={`font-bold tracking-tight text-[9px] tabular-nums transition-colors ${
          dualLive
            ? 'text-emerald-400 font-extrabold animate-pulse'
            : activeTx
            ? 'text-rose-400 font-extrabold animate-pulse'
            : activeRx
            ? 'text-indigo-400 font-extrabold'
            : 'text-emerald-400/90'
        }`}
      >
        {dualLive ? 'DUAL' : activeTx ? 'TX' : activeRx ? 'RX' : 'LIVE'}
      </span>
    </div>
  );
};
