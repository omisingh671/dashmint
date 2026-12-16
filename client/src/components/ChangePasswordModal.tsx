'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, X } from 'lucide-react';
import api from '@/lib/api';
import { getApiErrorMessage } from '@/lib/types';

function PasswordField({
  id,
  name,
  label,
  value,
  autoComplete,
  autoFocus,
  helpText,
  invalid,
  inputRef,
  onChange
}: {
  id: string;
  name: string;
  label: string;
  value: string;
  autoComplete: 'current-password' | 'new-password';
  autoFocus?: boolean;
  helpText?: string;
  invalid?: boolean;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  const helpId = `${id}-help`;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-semibold text-text-main">
        {label} <span aria-hidden="true" className="text-danger">*</span>
      </label>
      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={e => onChange(e.target.value)}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          required
          minLength={name === 'currentPassword' ? 1 : 8}
          maxLength={128}
          aria-invalid={invalid ? 'true' : undefined}
          aria-describedby={helpText ? helpId : undefined}
          className="block w-full rounded-xl border border-card-border bg-bg-main px-3.5 py-2.5 pr-11 text-sm text-text-main placeholder:text-text-muted focus:border-accent focus:outline-none"
        />
        <button
          type="button"
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible(prev => !prev)}
          className="absolute inset-y-0 right-1 my-auto grid size-8 place-items-center rounded-lg text-text-muted hover:bg-surface-hover hover:text-text-main"
        >
          {visible ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
        </button>
      </div>
      {helpText && (
        <p id={helpId} className="text-[11px] text-text-muted">
          {helpText}
        </p>
      )}
    </div>
  );
}

/** Accessible native modal dialog for updating the signed-in user's password. */
export default function ChangePasswordModal({
  open,
  onClose,
  userEmail
}: {
  open: boolean;
  onClose: () => void;
  userEmail: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const currentRef = useRef<HTMLInputElement>(null);
  const newRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const baseId = useId();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [invalidField, setInvalidField] = useState<'current' | 'new' | 'confirm' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [succeeded, setSucceeded] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const resetForm = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setError('');
    setInvalidField(null);
    setSubmitting(false);
    setSucceeded(false);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setInvalidField(null);

    if (!currentPassword) {
      setError('Enter your current password.');
      setInvalidField('current');
      currentRef.current?.focus();
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      setInvalidField('new');
      newRef.current?.focus();
      return;
    }
    if (newPassword === currentPassword) {
      setError('New password must be different from your current password.');
      setInvalidField('new');
      newRef.current?.focus();
      return;
    }
    if (confirmPassword !== newPassword) {
      setError('New password and confirmation do not match.');
      setInvalidField('confirm');
      confirmRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      await api.post('/auth/change-password', { currentPassword, newPassword });
      setSucceeded(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update password.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={handleClose}
      {...({ closedby: 'any' } as Record<string, unknown>)}
      className="m-auto w-[min(100vw-2rem,28rem)] rounded-2xl border border-card-border bg-card-bg p-6 text-text-main shadow-2xl backdrop:bg-scrim/60"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
            <KeyRound aria-hidden="true" className="size-4.5" />
          </div>
          <div className="min-w-0">
            <h1 id={titleId} className="text-base font-bold text-text-main">
              Change Password
            </h1>
            <p className="truncate text-xs text-text-muted">{userEmail}</p>
          </div>
        </div>
        <button
          type="button"
          aria-label="Close change password dialog"
          onClick={() => dialogRef.current?.close()}
          className="grid size-8 shrink-0 place-items-center rounded-lg text-text-muted hover:bg-surface-hover hover:text-text-main"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>

      {succeeded ? (
        <div className="space-y-4">
          <div role="status" className="flex items-start gap-2.5 rounded-xl border border-success-line bg-success-soft p-3.5 text-xs font-medium text-success-ink">
            <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>Password updated successfully. Use your new password next time you sign in.</span>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-on-accent hover:bg-accent-hover"
            >
              Done
            </button>
          </div>
        </div>
      ) : (
        <form method="POST" onSubmit={e => void handleSubmit(e)} noValidate className="space-y-4">
          {error && (
            <div role="alert" aria-live="polite" className="rounded-xl border border-danger-line bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger-ink">
              {error}
            </div>
          )}

          <PasswordField
            id={`${baseId}-current`}
            name="currentPassword"
            label="Current Password"
            value={currentPassword}
            autoComplete="current-password"
            autoFocus
            invalid={invalidField === 'current'}
            inputRef={currentRef}
            onChange={v => {
              setCurrentPassword(v);
              if (invalidField === 'current') setInvalidField(null);
            }}
          />

          <PasswordField
            id={`${baseId}-new`}
            name="newPassword"
            label="New Password"
            value={newPassword}
            autoComplete="new-password"
            helpText="Minimum 8 characters, different from current password."
            invalid={invalidField === 'new'}
            inputRef={newRef}
            onChange={v => {
              setNewPassword(v);
              if (invalidField === 'new') setInvalidField(null);
            }}
          />

          <PasswordField
            id={`${baseId}-confirm`}
            name="confirmPassword"
            label="Confirm New Password"
            value={confirmPassword}
            autoComplete="new-password"
            invalid={invalidField === 'confirm'}
            inputRef={confirmRef}
            onChange={v => {
              setConfirmPassword(v);
              if (invalidField === 'confirm') setInvalidField(null);
            }}
          />

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="rounded-xl border border-card-border bg-surface-subtle px-4 py-2 text-xs font-semibold text-text-main hover:bg-surface-hover"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-on-accent hover:bg-accent-hover disabled:opacity-50"
            >
              {submitting ? 'Updating...' : 'Update Password'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
