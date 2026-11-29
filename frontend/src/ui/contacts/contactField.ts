import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';

// Each theme defines this many --field-N colours; a Contatto or Gruppo keeps the same one on every device.
export const CONTACT_FIELDS = 6;

export const contactField = (id: TacitusId | GroupId): number =>
  [...id].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7) %
  CONTACT_FIELDS;
