export const pickLiveVideoTrack = (
  stream?: MediaStream,
): MediaStreamTrack | undefined => {
  if (!stream || typeof stream.getVideoTracks !== 'function') {
    return undefined;
  }
  const liveTracks = stream
    .getVideoTracks()
    .filter(track => track.readyState !== 'ended');
  if (liveTracks.length === 0) return undefined;
  for (let i = liveTracks.length - 1; i >= 0; i -= 1) {
    if (!liveTracks[i].muted && liveTracks[i].enabled !== false) {
      return liveTracks[i];
    }
  }
  for (let i = liveTracks.length - 1; i >= 0; i -= 1) {
    if (!liveTracks[i].muted) {
      return liveTracks[i];
    }
  }
  return liveTracks[liveTracks.length - 1];
};
