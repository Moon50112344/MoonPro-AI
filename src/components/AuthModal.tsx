import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { UserProfile } from '../types/moonpro';
import { apiRequest, ApiError, setSessionToken } from '../utils/api';
import { MoonProWordmark, MoonStudioLogo, MoonStudioWordmark } from './BrandMark';

interface AuthModalProps {
  requiresAdminSetup: boolean;
  sessionNotice?: string | null;
  onClose: () => void;
  onAuthenticated: (user: UserProfile) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  requiresAdminSetup,
  sessionNotice,
  onClose,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'setup' | 'login' | 'register'>(
    requiresAdminSetup ? 'setup' : 'login'
  );
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Please fill in all required fields.');
      return;
    }
    if (mode !== 'login' && password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    setLoading(true);
    try {
      const endpoint =
        mode === 'setup'
          ? '/api/auth/setup-admin'
          : mode === 'register'
            ? '/api/auth/register'
            : '/api/auth/login';

      const payload =
        mode === 'login'
          ? { identifier: email.trim(), password }
          : {
              email: email.trim(),
              username: username.trim() || undefined,
              displayName: displayName.trim() || undefined,
              password,
            };

      const res = await apiRequest<{ user: UserProfile; sessionToken?: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.sessionToken) {
        setSessionToken(res.sessionToken);
      }
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to authenticate with MoonPro server.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 mp-backdrop-enter"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-dialog-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-[#111827] text-[#f8fafc] p-6 shadow-2xl mp-modal-enter">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <MoonStudioLogo size="md" />
            <div>
              <h2 id="auth-dialog-title" className="font-display text-lg font-bold text-white leading-tight">
                {mode === 'setup' ? (
                  <>
                    Initialize <MoonProWordmark /> Admin
                  </>
                ) : mode === 'register' ? (
                  <>
                    Create <MoonProWordmark /> Account
                  </>
                ) : (
                  <>
                    Sign In to <MoonProWordmark />
                  </>
                )}
              </h2>
              <p className="mt-0.5 text-xs text-slate-300">
                Power by <MoonStudioWordmark className="font-semibold" />
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close authentication dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 mp-interactive-btn"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {sessionNotice && (
          <div
            role="status"
            className="mt-3 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/35 rounded-lg p-3 mp-alert-enter"
          >
            {sessionNotice}
          </div>
        )}

        {mode === 'setup' && (
          <p className="mt-3 text-xs text-slate-300 bg-[#0b1120] border border-slate-800 rounded-lg p-3">
            No accounts exist yet. Create the primary <MoonStudioWordmark className="font-medium" /> administrator account to unlock the workspace, system prompt controls, and model management.
          </p>
        )}

        {!requiresAdminSetup && (
          <div className="mt-4 flex gap-1 p-1 bg-[#0b1120] rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                mode === 'login' ? 'bg-[#3b82f6] text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                mode === 'register' ? 'bg-[#3b82f6] text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Register
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">
              {mode === 'login' ? 'Email or Username' : 'Email Address'}
            </label>
            <input
              id="auth-email"
              type={mode === 'login' ? 'text' : 'email'}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={mode === 'login' ? 'admin@moonstudio.local' : 'you@domain.com'}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0b1120] border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-[#3b82f6]"
            />
          </div>

          {mode !== 'login' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="auth-username" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Username
                </label>
                <input
                  id="auth-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="moonadmin"
                  className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-[#3b82f6]"
                />
              </div>
              <div>
                <label htmlFor="auth-display" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Display Name
                </label>
                <input
                  id="auth-display"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Moon Studio"
                  className="w-full px-3 py-2 rounded-lg bg-[#0b1120] border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-[#3b82f6]"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0b1120] border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-[#3b82f6]"
            />
          </div>

          {error && (
            <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-xs text-red-300 mp-alert-enter">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-lg bg-[#3b82f6] hover:bg-[#2563eb] disabled:opacity-60 text-white text-sm font-semibold mp-interactive-btn"
          >
            {loading
              ? 'Processing...'
              : mode === 'setup'
                ? 'Create Administrator & Enter'
                : mode === 'register'
                  ? 'Create Account'
                  : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
};
