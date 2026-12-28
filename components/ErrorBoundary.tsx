import React from 'react';
import { RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-[#0b1510] p-6 text-center text-white">
          <h1 className="font-display text-2xl font-extrabold">Saha Pro</h1>
          <p className="text-sm text-white/75">Beklenmedik bir hata oluştu.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex h-11 items-center gap-2 rounded-md bg-emerald-500 px-5 font-display text-base font-extrabold text-slate-950"
          >
            <RotateCcw className="h-4 w-4" />
            YENİDEN BAŞLAT
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
