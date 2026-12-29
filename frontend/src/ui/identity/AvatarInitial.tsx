import type { ComponentType } from 'react';

export type AvatarProps = { name: string; tacitusId?: string };
export type AvatarComponent = ComponentType<AvatarProps>;

export const AvatarInitial = ({ name }: AvatarProps) =>
  Array.from(name.trim())[0]?.toUpperCase() ?? '?';
