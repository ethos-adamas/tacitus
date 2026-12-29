import { createContext, useContext } from 'react';

export const OpenStickers = createContext<(() => void) | undefined>(undefined);
export const useOpenStickers = () => useContext(OpenStickers);
