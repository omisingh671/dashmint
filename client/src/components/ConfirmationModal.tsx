'use client';

import React, { useId, useRef } from 'react';
import { X, AlertTriangle } from 'lucide-react';
import { useDialogFocus } from '@/lib/useDialogFocus';

interface ConfirmationModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  variant?: 'danger' | 'info';
}

export default function ConfirmationModal({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  variant = 'danger'
}: ConfirmationModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useDialogFocus(isOpen, onCancel, dialogRef);

  if (!isOpen) return null;

  const isDanger = variant === 'danger';

  return (
    <div className="fixed inset-0 bg-scrim/40 backdrop-blur-sm z-100 flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="bg-card-bg border border-card-border rounded-3xl max-w-md w-full p-6 shadow-2xl relative focus:outline-none max-h-[85vh] overflow-y-auto"
      >
        <button
          type="button"
          onClick={onCancel}
          aria-label="Close dialog"
          className="absolute top-5 right-5 text-text-muted hover:text-text-main p-1 hover:bg-surface-hover rounded-lg transition-all cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex gap-4 pr-6">
          <div
            className={`p-3 rounded-2xl shrink-0 h-12 w-12 flex items-center justify-center border ${
              isDanger
                ? 'bg-danger-soft border-danger-line text-danger'
                : 'bg-accent-soft border-accent-line text-accent'
            }`}
          >
            <AlertTriangle className="h-6 w-6" />
          </div>

          <div className="space-y-1.5 flex-1 min-w-0">
            <h3 id={titleId} className="text-lg font-black text-text-main tracking-tight leading-none pt-2.5">
              {title}
            </h3>
            <p className="text-text-muted text-sm font-medium leading-relaxed pt-1">
              {message}
            </p>
          </div>
        </div>

        <div className="mt-6 pt-4 border-t border-card-border flex justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl bg-card-bg border border-card-border px-5 py-2.5 text-sm font-semibold text-text-muted hover:bg-surface-subtle hover:text-text-main cursor-pointer transition-all"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-xl px-5 py-2.5 text-sm font-bold text-on-accent shadow-lg active:scale-95 cursor-pointer border transition-all ${
              isDanger
                ? 'bg-danger hover:bg-danger-ink shadow-danger/20 border-danger-line/20'
                : 'bg-accent hover:bg-accent-hover shadow-accent/20 border-accent-line/20'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
