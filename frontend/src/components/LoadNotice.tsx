export default function LoadNotice({
  loading,
  error,
  onRetry,
}: {
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
}) {
  if (error) {
    return (
      <div className="text-sm text-slate-600 py-6 text-center">
        <div>{error}</div>
        {onRetry ? (
          <button className="btn-secondary mt-3" onClick={onRetry}>
            Retry
          </button>
        ) : null}
      </div>
    );
  }
  if (loading) return <div className="text-sm text-slate-400 py-6 text-center">Loading…</div>;
  return null;
}
