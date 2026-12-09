import type { TacitusId } from './tacitusId';

export type IdentitaLocale = {
  nickname: string;
  tacitusId: TacitusId;
};

export const MIN_NICKNAME_LENGTH = 3;
export const MAX_NICKNAME_LENGTH = 24;

export const normalizzaNickname = (nickname: string): string =>
  nickname.trim().toLowerCase();

export const validaNickname = (nickname: string): string | undefined => {
  const trimmed = nickname.trim();
  if (
    trimmed.length < MIN_NICKNAME_LENGTH ||
    trimmed.length > MAX_NICKNAME_LENGTH
  ) {
    return 'Il nickname deve avere tra 3 e 24 caratteri.';
  }
  if (!/^[A-Za-z0-9_]+$/.test(trimmed)) {
    return 'Usa solo lettere minuscole (a–z), numeri (0–9) o underscore (_).';
  }
  return undefined;
};

export const parseNickname = (nickname: string): string => {
  const error = validaNickname(nickname);
  if (error) {
    throw new Error(error);
  }
  return normalizzaNickname(nickname);
};
