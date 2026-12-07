import { X } from 'lucide-react';
import { ReactNode } from 'react';
import { createPortal } from 'react-dom';

export default function Modal({
  open,
  onClose,
  title,
  children,
  width = 'max-w-2xl',
  extra,
  fill = false,
  frame = '',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  width?: string;
  extra?: ReactNode;
  fill?: boolean;
  frame?: string;
}) {
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-floatUp">
      <div className={`bg-white rounded-2xl shadow-2xl w-full ${width} overflow-hidden ${fill ? `flex flex-col ${frame || 'h-[94vh] max-h-[94vh]'}` : ''}`}>
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-slate-100 shrink-0">
          <div className="font-semibold text-slate-800 pt-1 min-w-0">{title}</div>
          <div className="flex items-start gap-2 shrink-0">
            {extra}
            <button className="btn-ghost !px-1.5 !py-1" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>
        <div className={fill ? 'flex-1 min-h-0 overflow-hidden flex flex-col px-4 py-3' : 'p-5 max-h-[80vh] overflow-auto pretty-scroll'}>
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}
