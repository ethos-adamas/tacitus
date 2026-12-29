import { useState } from 'react';
import { selectFotoProfilo } from '../../application/identity/fotoProfilo';
import { useSelector } from '../../application/store/hooks';
import { AvatarInitial, type AvatarProps } from './AvatarInitial';

export const ProfilePhoto = ({ tacitusId, name }: AvatarProps) => {
  const src = useSelector(state => selectFotoProfilo(state, tacitusId));
  const [unreadable, setUnreadable] = useState<string>();
  const showInitial = () => setUnreadable(src);
  if (!src || src === unreadable) return <AvatarInitial name={name} />;

  return (
    <img
      className="profile-photo"
      src={src}
      alt=""
      draggable={false}
      onError={showInitial}
    />
  );
};
