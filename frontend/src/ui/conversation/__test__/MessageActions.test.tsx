import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, expect, it, vi } from 'vitest';
import { contattoAssociato } from '../../../application/store/eventi';
import { gruppoCreato } from '../../../application/store/gruppiSlice';
import { ultraPrivacyImpostata } from '../../../application/store/preferenzeChatSlice';
import { createTestStore } from '../../../application/store/store';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { UltraPrivacy } from '../../shell/UltraPrivacy';
import { ForwardDialog } from '../MessageActions';

const first = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const second = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const groupId = parseGroupId('6M6H1-AT5B9-4TP0J-V7BX4-V382PG');

const openForwardDialog = (privacy = false) => {
  const store = createTestStore();
  for (const tacitusId of [first, second]) {
    store.dispatch(
      contattoAssociato({ tacitusId, nickname: 'Studio', online: true }),
    );
  }
  store.dispatch(
    gruppoCreato({
      groupId,
      nome: 'Studio',
      creatoreId: first,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: 'Studio',
        creatorePublicKey: 'pk',
        epoca: 1,
        firma: 'sig',
      },
      membri: { [first]: { tacitusId: first, nickname: 'Studio', epoca: 1 } },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    }),
  );
  store.dispatch(ultraPrivacyImpostata(privacy));
  const actions = {
    busy: false,
    sendForward: vi.fn(),
    dismissForward: vi.fn(),
  };
  render(
    <Provider store={store}>
      <UltraPrivacy />
      <ForwardDialog actions={actions} />
    </Provider>,
  );
  return actions.sendForward;
};

afterEach(cleanup);

it('distingue contatti e gruppi omonimi anche dopo la ricerca e inoltra solo al contatto scelto', () => {
  // Given
  const send = openForwardDialog();

  // When
  fireEvent.change(screen.getByLabelText('Cerca destinatario'), {
    target: { value: 'stu' },
  });
  expect(
    screen.getByRole('button', { name: `Studio Gruppo ${groupId}` }),
  ).toBeDefined();
  expect(
    screen.getByRole('button', { name: `Studio Contatto ${first}` }),
  ).toBeDefined();
  fireEvent.click(
    screen.getByRole('button', { name: `Studio Contatto ${second}` }),
  );

  // Then
  expect(send).toHaveBeenCalledExactlyOnceWith({
    tipo: 'contatto',
    id: second,
  });
});

it('con Ultra Privacy il primo tocco rivela nome, tipo e ID senza inoltrare', () => {
  // Given
  const send = openForwardDialog(true);
  expect(screen.queryByRole('button', { name: /Studio/ })).toBeNull();

  // When
  const group = screen.getByText(groupId).closest('button')!;
  fireEvent.click(group);

  // Then
  expect(screen.getByRole('button', { name: `Studio Gruppo ${groupId}` })).toBe(
    group,
  );
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(group);
  expect(send).toHaveBeenCalledExactlyOnceWith({ tipo: 'gruppo', id: groupId });
});
