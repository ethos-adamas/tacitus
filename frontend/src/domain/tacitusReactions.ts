// Only these silent H.264 clips from backend/media/gif may travel as GIFs.
// Check name and size before accepting a transfer, then SHA-256 on its bytes.
const clips = new Map<string, [number, string]>([
  ['tc-amore.mp4', [61314, '7jkKK4yqGQXjoOzWbToPTIunOO3FrqI2EL7eYiwVIJE']],
  ['tc-caffe.mp4', [57718, 'DGZ4rfzCPgd133qQO93-Ekulc-Ym40eaKEha9M6kC7Q']],
  ['tc-cane.mp4', [67671, 'Faj8sAGZVZYnMdDmSk76IJ9tyD4lmCtYo2Bjo1TkGEY']],
  ['tc-ciao.mp4', [61949, 'zMlmr9xn-L9s1nza4ax01hKmtkjkH1H8mGKRRcNQNaY']],
  ['tc-cin.mp4', [77229, 'mWMi--_MYwl85dvAWG_Xx5ZNxjbOA3qIonYZI0Q4Fjs']],
  ['tc-felice.mp4', [86849, '4hXYd12wMFHS9oxXuCoaQBkym-k4zYRli-_Yyj1xNfY']],
  ['tc-festa.mp4', [70785, '3TSCAxo5qoqwqOelCskpIfHmfQIltD7YntYWd5A-qoA']],
  ['tc-gatto.mp4', [74207, 'HcmZu2Lz7MRM_66T6RzrdGI5o4nY3dqV_aqSErx7g4k']],
  ['tc-grazie.mp4', [64147, '_14ChqomwGxJaqA4jbxwyzdOrrJ5z4TTo9CexMF1EDQ']],
  ['tc-musica.mp4', [55802, '8x3gHGmNi_sXY33yLC-tkMV-jWUS9tWyJF4ePd2OAa0']],
  ['tc-notte.mp4', [46950, 'Tc0UekaZNUyBt57uWadu4UCFw1FE2isFxV5BlCmHnEA']],
  ['tc-pizza.mp4', [63199, 'qnMgYqEyzxI-5ytwFMo-nmG4mSsLwqICoUqQnfAsU8s']],
  ['tc-risata.mp4', [59866, 'hZON5Z63GY7fdCbs-0jluIBlPjPlRN9okY7Ehq381-Y']],
  ['tc-spazio.mp4', [49441, '_3bfMTCUdfeSZoVnq3qCxpdlHZ9iZWJlats05eZLSCw']],
  ['tc-triste.mp4', [44681, 'ceRfML9sCMf2J_qsLugDHe3FnIcRWX1dW0YcIwacqgY']],
  ['tc-wow.mp4', [101154, 'lqPC7BBvUonwe8zL5LICntYXAVkEa8bV9en6jCwe-FY']],
]);

export const reactionDigest = (name: string, size: number) => {
  const clip = clips.get(name);
  return clip?.[0] === size ? clip[1] : undefined;
};
