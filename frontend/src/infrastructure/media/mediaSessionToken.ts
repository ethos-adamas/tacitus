let mediaToken: string | undefined;

export const impostaMediaToken = (token?: string): void => {
  const normalized = token?.trim();
  mediaToken = normalized ? normalized : undefined;
};

export const leggiMediaToken = (): string | undefined => mediaToken;

export const azzeraMediaToken = (): void => {
  mediaToken = undefined;
};
