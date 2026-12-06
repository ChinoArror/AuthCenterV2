import React, { useState } from 'react';
import { ImagePlus } from 'lucide-react';

/**
 * Image picker with English button text. A native file input shows the browser's own language
 * ("No file chosen" in the visitor's locale), which the English-only product UI must avoid.
 */
export function ImageFileInput({ name, onFile }: { name?: string; onFile?: (file: File | undefined) => void }) {
  const [fileName, setFileName] = useState('');
  return (
    <span className="mt-2 flex items-center gap-3">
      <span className="ui-button-secondary inline-flex shrink-0 items-center gap-2">
        <ImagePlus className="h-4 w-4" aria-hidden="true" /> Choose image
      </span>
      <span className="min-w-0 truncate text-xs text-[var(--text-secondary)]">{fileName || 'No image selected'}</span>
      <input name={name} type="file" accept="image/*" className="sr-only" onChange={event => {
        const file = event.target.files?.[0];
        setFileName(file?.name ?? '');
        onFile?.(file);
      }} />
    </span>
  );
}
