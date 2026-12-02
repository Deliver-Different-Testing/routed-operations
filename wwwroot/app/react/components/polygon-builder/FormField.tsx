
export const INPUT_CLASS = 'w-full border border-[color:var(--dd-outline-variant)] rounded-lg px-3 py-1.5 text-sm bg-[color:var(--dd-surface-container)] text-[color:var(--mantine-color-text)] focus:outline-none focus:ring-2 focus:ring-[color:var(--mantine-primary-color-filled)] focus:border-[color:var(--mantine-primary-color-filled)]';

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[color:var(--mantine-color-text)] text-xs mb-1">{label}</span>
      {children}
    </label>
  );
}
