import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCombinedEmojiUsageCounts } from '../../../infrastructure/emoji/emojiFrequency';
import { registraEmojiReazione } from '../../../infrastructure/emoji/reactionFrequency';
import {
  findShortcodeToken,
  rankEmoji,
  rememberEmoji,
  replaceToken,
  searchEmoji,
} from '../emoji';

const dbMock = vi.hoisted(() => ({
  getEmojiBySearchQuery: vi.fn(),
  getPreferredSkinTone: vi.fn(),
  getTopFavoriteEmoji: vi.fn(),
  getEmojiByUnicodeOrName: vi.fn(),
  incrementFavoriteEmojiCount: vi.fn(),
}));

vi.mock('emoji-picker-element/database', () => ({
  default: class MockEmojiDatabase {
    getEmojiBySearchQuery = dbMock.getEmojiBySearchQuery;
    getPreferredSkinTone = dbMock.getPreferredSkinTone;
    getTopFavoriteEmoji = dbMock.getTopFavoriteEmoji;
    getEmojiByUnicodeOrName = dbMock.getEmojiByUnicodeOrName;
    incrementFavoriteEmojiCount = dbMock.incrementFavoriteEmojiCount;
  },
}));

describe('compositore Emoji', () => {
  it('apre i suggerimenti solo per uno shortcode iniziato al confine di una parola', () => {
    // Given
    const text = 'ciao :thu';

    // When
    const token = findShortcodeToken(text, 9);

    // Then
    expect(token).toEqual({
      start: 5,
      end: 9,
      query: 'thu',
    });
    expect(findShortcodeToken(':s', 2)).toEqual({
      start: 0,
      end: 2,
      query: 's',
    });
    expect(findShortcodeToken('ciao:', 5)).toBeUndefined();
    expect(findShortcodeToken(':', 1)).toBeUndefined();
    expect(findShortcodeToken(':smile:', 7)).toBeUndefined();
  });

  it('sostituisce soltanto lo shortcode selezionato', () => {
    // Given
    const text = 'ciao :thu dopo';
    const token = { start: 5, end: 9, query: 'thu' };

    // When
    const result = replaceToken(text, token, '👍');

    // Then
    expect(result).toBe('ciao 👍 dopo');
  });

  it('ordina prima gli shortcode con prefisso e applica la tonalità globale', () => {
    // Given
    const emojis = [
      {
        annotation: 'smiling face with hearts',
        shortcodes: ['smiling_face_with_hearts'],
        unicode: '🥰',
      },
      { annotation: 'red heart', shortcodes: ['heart'], unicode: '❤' },
      {
        annotation: 'hand',
        shortcodes: ['heart_hands'],
        unicode: '🫶',
        skins: [{ tone: 3, unicode: '🫶🏽' }],
      },
    ];

    // When
    const suggestions = rankEmoji('hea', emojis, 3);

    // Then
    expect(suggestions.map(({ shortcode }) => shortcode)).toEqual([
      'heart',
      'heart_hands',
      'smiling_face_with_hearts',
    ]);
    expect(suggestions[1].unicode).toBe('🫶🏽');
  });

  describe('classifica basata sulla frequenza di utilizzo', () => {
    beforeEach(() => {
      const storage = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      });
      dbMock.getEmojiBySearchQuery.mockResolvedValue(moonRecords);
      dbMock.getPreferredSkinTone.mockResolvedValue(0);
      dbMock.getTopFavoriteEmoji.mockResolvedValue([]);
      dbMock.getEmojiByUnicodeOrName.mockResolvedValue(null);
      dbMock.incrementFavoriteEmojiCount.mockResolvedValue(undefined);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.clearAllMocks();
    });

    const moonRecords = [
      { annotation: 'moon cake', shortcodes: ['moon_cake'], unicode: '🥮' },
      { annotation: 'new moon', shortcodes: ['new_moon'], unicode: '🌑' },
      {
        annotation: 'waxing crescent moon',
        shortcodes: ['waxing_crescent_moon'],
        unicode: '🌒',
      },
      {
        annotation: 'first quarter moon',
        shortcodes: ['first_quarter_moon'],
        unicode: '🌓',
      },
      {
        annotation: 'waxing gibbous moon',
        shortcodes: ['waxing_gibbous_moon'],
        unicode: '🌔',
      },
      { annotation: 'full moon', shortcodes: ['full_moon'], unicode: '🌕' },
      {
        annotation: 'waning gibbous moon',
        shortcodes: ['waning_gibbous_moon'],
        unicode: '🌖',
      },
      {
        annotation: 'last quarter moon',
        shortcodes: ['last_quarter_moon'],
        unicode: '🌗',
      },
      {
        annotation: 'crescent moon',
        shortcodes: ['crescent_moon'],
        unicode: '🌙',
      },
      {
        annotation: 'new moon face',
        shortcodes: ['new_moon_with_face'],
        unicode: '🌚',
      },
      {
        annotation: 'moon viewing ceremony',
        shortcodes: ['moon_ceremony'],
        unicode: '🎑',
      },
    ];

    it('promuove 🌚 in cima ai risultati di :moon dopo un solo utilizzo con rememberEmoji', async () => {
      // Given: 🌚 usata una sola volta
      await rememberEmoji('🌚');
      const counts = readCombinedEmojiUsageCounts();

      // When
      const suggestions = rankEmoji('moon', moonRecords, 0, counts);

      // Then: 🌚 è prima davanti a moon_cake e moon_ceremony
      expect(suggestions[0]).toMatchObject({
        unicode: '🌚',
        shortcode: 'new_moon_with_face',
      });
      expect(suggestions[1].shortcode).toBe('moon_cake');
      expect(suggestions[2].shortcode).toBe('moon_ceremony');
    });

    it('mantiene sempre primo lo shortcode esatto anche se un altra emoji ha frequenza maggiore', () => {
      // Given
      const counts = { '🌚': 25 };

      // When
      const suggestions = rankEmoji('moon_cake', moonRecords, 0, counts);

      // Then
      expect(suggestions[0]).toMatchObject({
        unicode: '🥮',
        shortcode: 'moon_cake',
      });
    });

    it('ordina le emoji usate per frequenza decrescente e usa score e ordine come tie-breaker', () => {
      // Given
      const counts = {
        '🌚': 5,
        '🌕': 2,
        '🎑': 2,
      };

      // When
      const suggestions = rankEmoji('moon', moonRecords, 0, counts);

      // Then: 🌚 (5) > 🎑 (2, score 1) > 🌕 (2, score 3) > 🥮 (0, score 1) > 🌑 (0, score 3)
      expect(suggestions.slice(0, 5).map(({ unicode }) => unicode)).toEqual([
        '🌚',
        '🎑',
        '🌕',
        '🥮',
        '🌑',
      ]);
    });

    it('abbina i conteggi normalizzando variation selector e tonalità della pelle', () => {
      // Given
      const records = [
        {
          annotation: 'heart hands',
          shortcodes: ['heart_hands'],
          unicode: '🫶',
        },
        { annotation: 'red heart', shortcodes: ['heart'], unicode: '❤' },
        {
          annotation: 'smiling face with hearts',
          shortcodes: ['smiling_face_with_hearts'],
          unicode: '🥰',
        },
      ];
      const counts = { '❤️': 4, '🫶🏽': 1 };

      // When
      const suggestions = rankEmoji('hea', records, 0, counts);

      // Then
      expect(suggestions.map(({ unicode }) => unicode)).toEqual([
        '❤',
        '🫶',
        '🥰',
      ]);
    });

    it('searchEmoji integra i preferiti IndexedDB già presenti e tollera errori di getTopFavoriteEmoji', async () => {
      // Given: localStorage vuoto, ma 🌚 è già nei preferiti IndexedDB di emoji-picker-element
      dbMock.getTopFavoriteEmoji.mockResolvedValueOnce([{ unicode: '🌚' }]);

      // When
      const fromFavorites = await searchEmoji('moon');

      // Then: 🌚 appare subito prima anche al primo avvio dopo l aggiornamento
      expect(dbMock.getTopFavoriteEmoji).toHaveBeenCalledWith(100);
      expect(fromFavorites[0]).toMatchObject({
        unicode: '🌚',
        shortcode: 'new_moon_with_face',
      });

      // Given: getTopFavoriteEmoji fallisce, ma l utente ha usato 🌕 come reazione
      dbMock.getTopFavoriteEmoji.mockRejectedValueOnce(new Error('idb error'));
      registraEmojiReazione('🌕');

      // When
      const fromReactions = await searchEmoji('moon');

      // Then: usa comunque il conteggio reazioni senza fallire
      expect(fromReactions[0]).toMatchObject({
        unicode: '🌕',
        shortcode: 'full_moon',
      });
    });

    it('rememberEmoji normalizza in localStorage, risolve lo unicode base per IndexedDB e non fallisce se IDB rifiuta', async () => {
      // Given
      dbMock.getEmojiByUnicodeOrName.mockResolvedValueOnce({ unicode: '👍' });

      // When
      await rememberEmoji('👍🏽');

      // Then
      expect(readCombinedEmojiUsageCounts()['👍']).toBe(1);
      expect(dbMock.incrementFavoriteEmojiCount).toHaveBeenCalledWith('👍');

      // Given: errore IndexedDB
      dbMock.incrementFavoriteEmojiCount.mockRejectedValueOnce(
        new Error('idb blocked'),
      );

      // When / Then: non rigetta e salva comunque in localStorage
      await expect(rememberEmoji('🌚')).resolves.toBeUndefined();
      expect(readCombinedEmojiUsageCounts()['🌚']).toBe(1);
    });
  });
});
