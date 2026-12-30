import { chooseAttachment, contacts, expect, test } from './scenarios.js';

const tone = () => {
  const hz = 16000;
  const samples = hz * 12;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(hz, 24);
  wav.writeUInt32LE(hz * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    wav.writeInt16LE(1024 * Math.sin((i * 440 * 2 * Math.PI) / hz), 44 + i * 2);
  return wav;
};

test('#3 · un file WAV ricevuto si ascolta e si controlla nella chat', async ({
  page,
  peer,
}) => {
  // Given
  await contacts(page, peer);
  const attachment = await chooseAttachment(page, 'Allega file');
  await attachment.setFiles({
    name: 'tono.wav',
    mimeType: 'audio/wav',
    buffer: tone(),
  });
  const file = peer.getByRole('article').filter({ hasText: 'tono.wav' });
  await expect(file).toBeVisible();
  const play = file.getByRole('button', { name: /riproduci|ascolta/i });
  const pause = file.getByRole('button', { name: /pausa/i });
  const position = file.getByRole('slider');
  const elapsed = async () => Number(await position.inputValue());

  // When
  await expect(play).toBeVisible();
  await play.click();
  await expect(pause).toBeVisible();
  await expect.poll(elapsed).toBeGreaterThan(0);
  await pause.click();

  // Then
  await expect(play).toBeVisible();
  await expect(file).toContainText('0:12');
  // Allow the slider to show its final update after the pause.
  await peer.waitForTimeout(300);
  const stopped = await elapsed();
  await peer.waitForTimeout(450);
  expect(await elapsed()).toBeCloseTo(stopped, 1);

  // When
  const bar = await position.boundingBox();
  if (!bar) throw new Error('Il cursore audio non è visibile');
  await position.click({ position: { x: bar.width / 2, y: bar.height / 2 } });

  // Then
  await expect.poll(elapsed).toBeCloseTo(6, 0);
  await play.click();
  await expect.poll(elapsed).toBeGreaterThan(6.6);
  await pause.click();
  await expect(
    file.getByRole('button', { name: /Scarica tono.wav/ }),
  ).toBeVisible();
});
