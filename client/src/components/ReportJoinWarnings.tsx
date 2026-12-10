export default function ReportJoinWarnings({ warnings }: { warnings?: string[] }) {
  if (!warnings?.length) return null;

  return (
    <div role="status" className="rounded-xl border border-warning-line bg-warning-soft p-3 text-sm text-warning-ink">
      <p className="font-semibold">Join source needs review</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {warnings.map(warning => <li key={warning}>{warning}</li>)}
      </ul>
    </div>
  );
}
