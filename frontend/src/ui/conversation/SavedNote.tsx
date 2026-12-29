import { memo, useMemo, useState, type ChangeEvent } from 'react';
import { Bell, Tags, UserRound, Users } from 'lucide-react';
import { organizzaNota } from '../../application/messaging/organizzaNota';
import {
  useDispatch,
  useSelector,
  useStore,
} from '../../application/store/hooks';
import { conversazioneSelezionata } from '../../application/store/conversazioniSlice';
import { gruppoSelezionato } from '../../application/store/eventi';
import { avvisoMostrato } from '../../application/store/feedbackSlice';
import { navigazioneMessaggioRichiesta } from '../../application/store/navigazioneSlice';
import type { RootState } from '../../application/store/rootReducer';
import { estrattoRisposta, type Messaggio } from '../../domain/messaggi';
import { parseOrganizzazione } from '../../domain/organizzazione';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { nomeVisualizzatoContatto } from '../../domain/relazioni';
import { contactField } from '../contacts/contactField';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { Button } from '../kit/Button';
import { CheckboxField, SelectField, TextInput, TextArea } from '../kit/Fields';
import { Modal } from '../kit/Modal';

const localTime = (time?: number) => {
  if (!time) return '';
  const local = time - new Date(time).getTimezoneOffset() * 60000;
  return new Date(local).toISOString().slice(0, 16);
};
export const NoteForm = ({
  message,
  close,
}: {
  message: Messaggio;
  close: () => void;
}) => {
  const dispatch = useDispatch();
  const data = message.organizzazione;
  const [tags, setTags] = useState(data?.etichette.join(', ') ?? '');
  const [date, setDate] = useState(localTime(data?.promemoria));
  const [tasks, setTasks] = useState(
    data?.lista.map(t => t.testo).join('\n') ?? '',
  );
  const [error, setError] = useState('');
  const changeLabels = (event: ChangeEvent<HTMLInputElement>) =>
    setTags(event.currentTarget.value);
  const changeTime = (event: ChangeEvent<HTMLInputElement>) =>
    setDate(event.currentTarget.value);
  const changeTasks = (event: ChangeEvent<HTMLTextAreaElement>) =>
    setTasks(event.currentTarget.value);
  const save = () => {
    const etichette = tags
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);
    const completed = new Map<string, boolean[]>();
    for (const task of data?.lista ?? []) {
      const states = completed.get(task.testo) ?? [];
      states.push(task.fatto);
      completed.set(task.testo, states);
    }
    const lista = tasks
      .split('\n')
      .map(t => t.trim())
      .filter(Boolean)
      .map(testo => ({ testo, fatto: completed.get(testo)?.shift() ?? false }));
    const parsed = parseOrganizzazione({
      etichette,
      lista,
      promemoria: date ? new Date(date).getTime() : undefined,
      aggiornatoIl: Date.now(),
    });
    if (!parsed) {
      setError(
        'Usa fino a 12 etichette di 32 caratteri e 50 voci di 200 caratteri. Verifica anche la data.',
      );
      return;
    }
    dispatch(organizzaNota(message.id, parsed));
    close();
  };
  return (
    <Modal title="Organizza nota" open onOpenChange={close} footer={null}>
      <label className="field-label">
        Etichette
        <TextInput
          data-private-edit
          placeholder="Casa, lavoro"
          value={tags}
          onChange={changeLabels}
        />
      </label>
      <label className="field-label">
        Promemoria
        <TextInput
          data-private-edit
          type="datetime-local"
          value={date}
          onChange={changeTime}
        />
      </label>
      <small>
        Gli avvisi compaiono in Tacitus quando è aperto e sbloccato, anche al
        rientro.
      </small>
      <label className="field-label">
        Lista di controllo
        <TextArea
          data-private-edit
          rows={4}
          placeholder="Una voce per riga"
          value={tasks}
          onChange={changeTasks}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <Button onClick={save}>Salva modifiche</Button>
    </Modal>
  );
};

type Origin = NonNullable<Messaggio['origine']>;

const sourceTitle = (state: RootState, origin: Origin) => {
  if (origin.tipo === 'gruppo')
    return state.gruppi.perGruppo[origin.scopeId as GroupId]?.nome;
  const contact = state.relazioni.contatti[origin.scopeId as TacitusId];
  return contact && nomeVisualizzatoContatto(contact);
};

const missingSource = (origin: Origin) =>
  origin.tipo === 'gruppo'
    ? 'Gruppo non disponibile'
    : 'Contatto non disponibile';

const sourceChat = (state: RootState, origin: Origin) =>
  origin.tipo === 'gruppo'
    ? state.gruppi.perGruppo[origin.scopeId as GroupId]
    : state.conversazioni.perContatto[origin.scopeId as TacitusId];

type SavedSourceProps = { origin: Origin; preview?: boolean };

export const SavedSource = memo(({ origin, preview }: SavedSourceProps) => {
  const title = useSelector(state => sourceTitle(state, origin));
  const available = useSelector(state => !!sourceChat(state, origin));
  const store = useStore();
  const dispatch = useDispatch();
  const visit = () => {
    const state = store.getState();
    const chat = sourceChat(state, origin);
    if (
      !sourceTitle(state, origin) ||
      !chat?.messaggi.some(m => m.id === origin.messageId)
    ) {
      dispatch(
        avvisoMostrato(
          'Messaggio originale non disponibile su questo dispositivo.',
        ),
      );
      return;
    }
    dispatch(
      origin.tipo === 'gruppo'
        ? gruppoSelezionato(origin.scopeId as GroupId)
        : conversazioneSelezionata(origin.scopeId as TacitusId),
    );
    dispatch(navigazioneMessaggioRichiesta(origin));
  };
  return (
    <>
      <span
        className="avatar saved-source-avatar"
        data-field={title ? contactField(origin.scopeId) : undefined}
        aria-hidden="true">
        {origin.tipo === 'gruppo' ? (
          <Users size={20} />
        ) : title ? (
          <ProfilePhoto tacitusId={origin.scopeId} name={title} />
        ) : (
          <UserRound size={20} />
        )}
      </span>
      {title && available && !preview ? (
        <button
          type="button"
          className="saved-source-name"
          title="Vai al messaggio originale"
          onClick={visit}>
          <bdi>{title}</bdi>
        </button>
      ) : (
        <span className="saved-source-name">
          <bdi>{title ?? missingSource(origin)}</bdi>
        </span>
      )}
    </>
  );
});

export const SavedNote = memo(
  ({
    message,
    onOrganize,
  }: {
    message: Messaggio;
    onOrganize: (id: string) => void;
  }) => {
    const dispatch = useDispatch();
    const data = message.organizzazione;
    const show = () => onOrganize(message.id);
    return (
      <div className="saved-note">
        {data?.lista.map((item, index) => {
          const toggle = (fatto: boolean) =>
            dispatch(
              organizzaNota(message.id, {
                ...data,
                lista: data.lista.map((t, i) =>
                  i === index ? { ...t, fatto } : t,
                ),
              }),
            );
          return (
            <CheckboxField
              key={index}
              label={item.testo}
              checked={item.fatto}
              onCheckedChange={toggle}
            />
          );
        })}
        <div className="note-tools">
          {data?.etichette.map(tag => (
            <span key={tag}>#{tag}</span>
          ))}
          {data?.promemoria && (
            <span>
              <Bell size={13} />{' '}
              {new Date(data.promemoria).toLocaleString('it-IT', {
                dateStyle: 'short',
                timeStyle: 'short',
              })}
            </span>
          )}
          <Button
            variant="ghost"
            className="organize-note"
            title="Etichette, lista e promemoria"
            aria-label="Organizza nota"
            onClick={show}>
            <Tags size={16} />
          </Button>
        </div>
      </div>
    );
  },
);

const SourceOption = ({ origin }: { origin?: Origin }) => {
  const title = useSelector(state =>
    origin
      ? (sourceTitle(state, origin) ?? missingSource(origin))
      : 'Note personali',
  );
  return <option value={origin?.scopeId ?? 'mine'}>{title}</option>;
};

const pageSize = 30;
export const SavedOrganizer = ({
  messages,
  onJump,
}: {
  messages: readonly Messaggio[];
  onJump: (id: string) => void;
}) => {
  const [source, setSource] = useState('');
  const [tag, setTag] = useState('');
  const [page, setPage] = useState(0);
  const { labels, sources } = useMemo(() => {
    const labels = new Set<string>();
    const sources = new Map<string, Origin | undefined>();
    for (const m of messages) {
      for (const label of m.organizzazione?.etichette ?? []) labels.add(label);
      const id = m.origine?.scopeId ?? 'mine';
      if (!sources.has(id)) sources.set(id, m.origine);
    }
    return { labels: Array.from(labels).sort(), sources: Array.from(sources) };
  }, [messages]);
  const results = useMemo(
    () =>
      messages
        .filter(
          m =>
            (!source ||
              (source === 'reminders'
                ? m.organizzazione?.promemoria
                : (m.origine?.scopeId ?? 'mine') === source)) &&
            (!tag || m.organizzazione?.etichette.includes(tag)),
        )
        .reverse(),
    [messages, source, tag],
  );
  const changeSource = (e: ChangeEvent<HTMLSelectElement>) => {
    setSource(e.currentTarget.value);
    setPage(0);
  };
  const changeTag = (e: ChangeEvent<HTMLSelectElement>) => {
    setTag(e.currentTarget.value);
    setPage(0);
  };
  const prev = () => setPage(p => p - 1);
  const next = () => setPage(p => p + 1);
  if (!messages.length) return null;
  return (
    <details className="saved-organizer" open>
      <summary>Organizza i salvati</summary>
      <SelectField
        data-private
        aria-label="Filtra per provenienza"
        value={source}
        onChange={changeSource}>
        <option value="">Tutte le conversazioni</option>
        <option value="reminders">Con promemoria</option>
        {sources.map(([id, origin]) => (
          <SourceOption key={id} origin={origin} />
        ))}
      </SelectField>
      <SelectField
        data-private
        aria-label="Filtra per etichetta"
        value={tag}
        onChange={changeTag}>
        <option value="">Tutte le etichette</option>
        {labels.map(label => (
          <option key={label} value={label}>
            {label}
          </option>
        ))}
      </SelectField>
      <div className="saved-results">
        {results.slice(page * pageSize, (page + 1) * pageSize).map(m => {
          const select = () => onJump(m.id);
          return (
            <Button data-private variant="ghost" key={m.id} onClick={select}>
              {estrattoRisposta(m)}
            </Button>
          );
        })}
        {!results.length && <small>Nessuna nota trovata.</small>}
      </div>
      {results.length > pageSize && (
        <div className="media-actions">
          <Button variant="ghost" disabled={!page} onClick={prev}>
            Precedenti
          </Button>
          <Button
            variant="ghost"
            disabled={(page + 1) * pageSize >= results.length}
            onClick={next}>
            Successivi
          </Button>
        </div>
      )}
    </details>
  );
};
