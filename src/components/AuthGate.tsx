import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { WorkspaceUser } from '../../shared/types';

interface AuthGateProps {
  needsSetup: boolean;
  defaultAdminEmail: string;
  onAuthenticated: (user: WorkspaceUser) => void;
}

export function AuthGate({ needsSetup, defaultAdminEmail, onAuthenticated }: AuthGateProps) {
  const [name, setName] = useState('Julius Musoni');
  const [email, setEmail] = useState(defaultAdminEmail || 'reberoedu@gmail.com');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (needsSetup && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = needsSetup ? '/api/auth/setup' : '/api/auth/login';
      const payload = needsSetup ? { name, email, password } : { email, password };
      const res = await apiFetch<{ user: WorkspaceUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col justify-center px-4 py-12">
      <div className="w-full max-w-md mx-auto">
        <div className="mb-8 text-center">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-[#111827] border border-white/10 mb-4">
            {needsSetup ? (
              <ShieldCheck className="w-5 h-5 text-blue-400" />
            ) : (
              <Lock className="w-5 h-5 text-blue-400" />
            )}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            News+ Social Publisher
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            Rebero Incorporated Tech Ltd · Publishing &amp; Editorial Control
          </p>
        </div>

        <div className="bg-[#111827] border border-white/10 rounded-xl p-6 sm:p-8">
          <h2 className="text-lg font-semibold text-white">
            {needsSetup ? 'Claim Workspace Admin Access' : 'Sign in to Workspace'}
          </h2>
          <p className="mt-1.5 text-sm text-slate-400 leading-relaxed">
            {needsSetup
              ? 'Create the primary Administrator credentials to protect LinkedIn OAuth tokens, approvals, and scheduled publishing.'
              : 'Authenticate with your workspace account to manage News+ drafts, approvals, and LinkedIn publishing.'}
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {needsSetup && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Administrator Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#090d16] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  placeholder="Julius Musoni"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">
                Work Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#090d16] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                placeholder="reberoedu@gmail.com"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                {needsSetup ? 'Create Admin Password (min 8 chars)' : 'Password'}
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={needsSetup ? 8 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#090d16] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                placeholder="Enter password"
              />
            </div>

            {needsSetup && (
              <div>
                <label htmlFor="auth-confirm" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Confirm Password
                </label>
                <input
                  id="auth-confirm"
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#090d16] border border-white/10 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  placeholder="Repeat password"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="text-sm text-red-400 bg-red-950/40 border border-red-500/20 rounded-lg px-3.5 py-2.5"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
            >
              {submitting
                ? 'Verifying...'
                : needsSetup
                  ? 'Initialize Admin Workspace'
                  : 'Sign In'}
            </button>
          </form>
        </div>

        <p className="mt-6 text-center text-xs text-slate-500">
          Rebero Incorporated Tech Ltd · Isolated Publishing Environment
        </p>
      </div>
    </div>
  );
}
