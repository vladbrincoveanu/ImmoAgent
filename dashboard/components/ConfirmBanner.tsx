'use client';

interface Props { status?: string; german?: boolean; }

export function ConfirmBanner({ status, german: de = false }: Props) {
  if (!status) return null;
  if (status === 'ok') {
    return (
      <div className="bg-good text-white text-sm font-medium text-center py-3 px-4">
        {de ? '✓ Alarm aktiv. Wir schreiben dir, sobald eine passende Wohnung erscheint.'
          : '✓ Alert confirmed! You’ll receive emails when new matching listings appear.'}
      </div>
    );
  }
  if (status === 'already') {
    return (
      <div className="bg-bg border-b border-line text-ink-2 text-sm text-center py-3 px-4">
        {de ? 'Dieser Link wurde schon verwendet oder ist abgelaufen.' : 'This link was already used or has expired.'}
      </div>
    );
  }
  return (
    <div className="bg-red-50 border-b border-red-200 text-red-700 text-sm text-center py-3 px-4">
      Confirmation link invalid or expired. Please sign up again.
    </div>
  );
}
