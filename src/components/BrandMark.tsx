import React from 'react';

interface LogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<LogoProps['size']>, string> = {
  xs: 'w-6 h-6 rounded-md',
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-12 h-12 rounded-xl',
};

export const MoonStudioLogo: React.FC<LogoProps> = ({ size = 'sm', className = '' }) => {
  return (
    <span
      className={`inline-flex items-center justify-center overflow-hidden border border-slate-700/80 bg-[#0b1120] shrink-0 ${SIZE_CLASSES[size]} ${className}`}
    >
      <img
        src="/assets/logo.jpg"
        alt="Moon Studio logo"
        className="w-full h-full object-cover"
      />
    </span>
  );
};

export const MoonProWordmark: React.FC<{ className?: string }> = ({ className = '' }) => {
  return (
    <span className={`inline-block whitespace-nowrap ${className}`}>
      <span className="text-[#FFFFFF]">Moon</span>
      <span className="text-[#3B82F6]">Pro</span>
    </span>
  );
};

export const MoonStudioWordmark: React.FC<{ className?: string }> = ({ className = '' }) => {
  return (
    <span className={`inline-block whitespace-nowrap ${className}`}>
      <span className="text-[#FFFFFF]">Moon</span>{' '}
      <span className="text-[#3B82F6]">Studio</span>
    </span>
  );
};
