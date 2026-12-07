export default function Footer() {
  return (
    <footer className="px-8 py-4">
      <div className="max-w-[1600px] mx-auto flex items-center gap-2 text-xs text-slate-400">
        <img src="/assets/amdocs-brand.png" alt="amdocs" className="h-6" />
        <span className="opacity-70">&middot; {new Date().getFullYear()}</span>
      </div>
    </footer>
  );
}
