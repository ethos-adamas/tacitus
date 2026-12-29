import { Bold, Italic, Strikethrough, Code } from 'lucide-react';
export const formats = [
  { key: 'b', marker: '**', label: 'Grassetto', icon: Bold },
  { key: 'i', marker: '_', label: 'Corsivo', icon: Italic },
  { key: 's', marker: '~~', label: 'Barrato', icon: Strikethrough },
  { key: 'e', marker: '`', label: 'Codice', icon: Code },
];

export const keyboardFormat = (key: string) =>
  formats.find(f => f.key === key.toLowerCase())?.marker;
