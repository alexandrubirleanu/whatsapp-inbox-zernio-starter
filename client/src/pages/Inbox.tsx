import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, FormEvent } from 'react'
import { useSession } from '../lib/auth'

type Conversation = {
  id: number
  contact: {
    id: number
    name: string
    phone: string
  }
  ownerName: string
  lastMessageAt: string | null
  lastInboundMessageAt: string | null
  hasUnread: boolean
}

// Viste salvate stile Close.com (Saved/Smart Views): un filtro sullo stato della
// finestra 24h con un nome, richiamabile con un click. Salvate in localStorage
// (per browser, non condivise tra il team) — nessuna tabella DB per una feature
// ancora esplorativa, così è a costo zero cambiarla se non è quello che serve.
const SAVED_VIEWS_STORAGE_KEY = 'ui-inbox-saved-views'

type WindowFilter = 'all' | 'open' | 'closing_soon' | 'closed'

type SavedView = {
  id: string
  name: string
  windowFilter: WindowFilter
}

function loadSavedViews(): SavedView[] {
  try {
    const raw = window.localStorage.getItem(SAVED_VIEWS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function persistSavedViews(views: SavedView[]): void {
  try {
    window.localStorage.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify(views))
  } catch {
    // localStorage non disponibile (privacy mode, ecc.): la vista non viene salvata,
    // non blocchiamo l'uso del filtro nella sessione corrente.
  }
}

type Message = {
  id: number
  conversationId: number
  direction: 'inbound' | 'outbound'
  body: string | null
  attachmentType: string | null
  attachmentUrl: string | null
  zernioMessageId: string | null
  status: string
  statusDetail: string | null
  createdAt: string
}

// Stato di consegna sotto ogni messaggio in uscita, in parole + spunte stile WhatsApp:
// "Inviato ✓", "Consegnato ✓✓", "Letto ✓✓" (blu), "Non recapitato ⚠" (il perché
// dell'errore è mostrato come riga rossa sotto la bolla, non qui). Le parole rendono
// lo stato leggibile a colpo d'occhio anche a chi non conosce la convenzione delle spunte.
function MessageStatusTicks({ status }: { status: string }) {
  if (status === 'failed') {
    return (
      <span title="Non recapitato" style={{ color: '#ffb4a8', fontWeight: 600 }}>
        Non recapitato ⚠
      </span>
    )
  }

  if (status === 'read') {
    return (
      <span title="Letto">
        Letto <span style={{ color: '#53bdeb' }}>✓✓</span>
      </span>
    )
  }

  if (status === 'delivered') {
    return <span title="Consegnato">Consegnato ✓✓</span>
  }

  return <span title="Inviato">Inviato ✓</span>
}

function MessageAttachment({ type, url }: { type: string; url: string }) {
  // Zernio/Meta usano etichette non sempre uniformi (es. "image/jpeg", "voice", "ptt"):
  // normalizziamo e matchiamo per prefisso, così un tipo leggermente diverso non fa cadere
  // l'allegato nel fallback "link generico".
  const t = (type || '').toLowerCase()

  if (t === 'image' || t === 'sticker' || t === 'gif' || t.startsWith('image')) {
    return (
      <img
        src={url}
        alt={t === 'gif' ? 'GIF' : 'Immagine'}
        style={{ maxWidth: '100%', maxHeight: 260, borderRadius: 'var(--ui-radius-card)', display: 'block' }}
      />
    )
  }

  if (t === 'video' || t.startsWith('video')) {
    return (
      <video controls preload="metadata" style={{ maxWidth: '100%', maxHeight: 260, borderRadius: 'var(--ui-radius-card)', display: 'block' }}>
        <source src={url} />
      </video>
    )
  }

  // Audio / voice note. I vocali WhatsApp arrivano spesso come tipo 'voice'/'ptt' (prima
  // cadevano nel link generico, quindi nessun player) e in OGG-opus, che Safari/iOS NON
  // riproduce inline. Mostriamo il player nativo (funziona su Chrome/Android) PIU' un link
  // "scarica / apri" sempre disponibile, così l'ascolto è possibile su qualsiasi browser.
  if (t === 'audio' || t === 'voice' || t === 'ptt' || t.startsWith('audio')) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxWidth: 320 }}>
        <audio controls preload="metadata" src={url} style={{ width: '100%' }} />
        <a href={url} target="_blank" rel="noreferrer" style={{ fontSize: '0.72rem', color: 'var(--ui-steel)', textDecoration: 'underline' }}>
          ⬇ Scarica / apri il vocale
        </a>
      </div>
    )
  }

  return (
    <a href={url} target="_blank" rel="noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>
      Allegato ({type})
    </a>
  )
}

type TemplateStatus = 'APPROVED' | 'PENDING' | 'REJECTED'
type TemplateCategory = 'AUTHENTICATION' | 'MARKETING' | 'UTILITY'

type VariableMapping = { paramIndex: number; field: string }

type Template = {
  id: number | string
  name: string
  status: TemplateStatus
  category: TemplateCategory
  language: string
  components: unknown
  variableMappings?: VariableMapping[]
}

// Le uniche mappature che l'invio può autocompilare davvero: il nome del contatto è
// sempre disponibile (nuova conversazione o risposta), email/telefono solo quando li
// conosciamo nel contesto — se manca il dato si lascia comunque il campo vuoto/manuale.
const VARIABLE_FIELD_LABELS: Record<string, string> = {
  name: 'Nome contatto',
  email: 'Email contatto',
  phone: 'Telefono contatto',
  custom: 'Testo libero (lo scrivi tu ogni volta)',
}

const VARIABLE_FIELD_OPTIONS = ['custom', 'name', 'email', 'phone'] as const

function detectPlaceholderIndices(bodyText: string): number[] {
  const matches = bodyText.match(/\{\{(\d+)\}\}/g) ?? []
  const indices = new Set(matches.map((m) => Number(m.replace(/[{}]/g, ''))))
  return Array.from(indices).sort((a, b) => a - b)
}

// Precompila i "Valore N" con il dato reale del contatto quando il template ha una
// mappatura nota per quella posizione (es. {{1}} = nome) — resta comunque modificabile
// a mano prima dell'invio, non è un automatismo che nasconde cosa sta per partire.
function autoFillParamsFromMappings(
  mappings: VariableMapping[] | undefined,
  count: number,
  contact: { name?: string; email?: string | null; phone?: string } | null,
): string[] {
  const mappingByIndex = new Map((mappings ?? []).map((m) => [m.paramIndex, m.field]))

  return Array.from({ length: count }, (_, i) => {
    const field = mappingByIndex.get(i + 1)
    if (!contact || !field) return ''
    if (field === 'name') return contact.name ?? ''
    if (field === 'email') return contact.email ?? ''
    if (field === 'phone') return contact.phone ?? ''
    return ''
  })
}

const CATEGORY_OPTIONS: { value: TemplateCategory; label: string }[] = [
  { value: 'AUTHENTICATION', label: 'Autenticazione' },
  { value: 'MARKETING', label: 'Marketing' },
  { value: 'UTILITY', label: 'Utility' },
]

function extractTemplateBodyText(components: unknown): string | null {
  if (!Array.isArray(components) || components.length === 0) return null
  const first = components[0] as { text?: unknown } | undefined
  if (first && typeof first.text === 'string') return first.text
  return null
}

function countTemplateParams(components: unknown): number {
  const text = extractTemplateBodyText(components)
  if (!text) return 0
  const matches = text.match(/\{\{\d+\}\}/g)
  return matches ? new Set(matches).size : 0
}

// Anteprima live: sostituisce {{1}}, {{2}}... con i valori già inseriti, altrimenti
// mostra un placeholder leggibile finché l'utente non li compila.
function renderTemplatePreview(bodyText: string, params: string[]): string {
  return bodyText.replace(/\{\{(\d+)\}\}/g, (_match, indexStr: string) => {
    const value = params[Number(indexStr) - 1]
    return value && value.trim() ? value : `[valore ${indexStr}]`
  })
}

const WINDOW_HOURS = 24
const WINDOW_MS = WINDOW_HOURS * 60 * 60 * 1000
const WINDOW_CLOSING_SOON_MS = 3 * 60 * 60 * 1000

type WindowStatus = 'open' | 'closing_soon' | 'closed'

// Finestra 24h Meta: stessa logica usata sia per il pallino compatto in lista
// sia per il badge del thread selezionato, a partire dal MAX(inbound.createdAt).
// Verde finché resta più di 3h, giallo nelle ultime 3h, rosso se scaduta.
function getWindowStatus(lastInboundMessageAt: string | null, now: number): WindowStatus | null {
  if (!lastInboundMessageAt) return null
  const msRemaining = new Date(lastInboundMessageAt).getTime() + WINDOW_MS - now
  if (msRemaining <= 0) return 'closed'
  if (msRemaining <= WINDOW_CLOSING_SOON_MS) return 'closing_soon'
  return 'open'
}

const WINDOW_STATUS_COLOR: Record<WindowStatus, string> = {
  open: 'var(--ui-mint)',
  closing_soon: '#d9a520',
  closed: '#c9564a',
}

const WINDOW_STATUS_LABEL: Record<WindowStatus, string> = {
  open: 'Finestra 24h aperta',
  closing_soon: 'Finestra 24h in scadenza, meno di 3 ore',
  closed: 'Finestra 24h scaduta, serve un template per riscrivere',
}

// Testo leggero "mancano Xh"/"mancano Xm" per l'anteprima in lista — solo quando
// la finestra è ancora aperta (nulla da contare alla rovescia se è già scaduta).
function hoursRemainingLabel(lastInboundMessageAt: string | null, now: number): string | null {
  if (!lastInboundMessageAt) return null
  const msRemaining = new Date(lastInboundMessageAt).getTime() + WINDOW_MS - now
  if (msRemaining <= 0) return null
  const hours = Math.floor(msRemaining / (60 * 60 * 1000))
  const minutes = Math.floor((msRemaining % (60 * 60 * 1000)) / (60 * 1000))
  return hours > 0 ? `mancano ${hours}h` : `mancano ${minutes}m`
}

function errorBoxStyle(kind: 'error' | 'notice'): CSSProperties {
  if (kind === 'notice') {
    return {
      background: '#fdf3d8',
      color: '#7a5c00',
      border: '1px solid #f0d989',
      borderRadius: 'var(--ui-radius-card)',
      padding: '0.5rem 0.7rem',
      fontSize: '0.85rem',
    }
  }
  return {
    background: '#fdecea',
    color: '#8a1f11',
    border: '1px solid #f3b4ab',
    borderRadius: 'var(--ui-radius-card)',
    padding: '0.5rem 0.7rem',
    fontSize: '0.85rem',
  }
}

type TemplatePickerState = {
  templates: Template[]
  templatesLoading: boolean
  templatesError: string | null
  selectedTemplateName: string
  templateParams: string[]
  onSelectTemplate: (name: string) => void
  onTemplateParamChange: (index: number, value: string) => void
  showNewTemplateForm: boolean
  onToggleNewTemplateForm: () => void
  newTemplateName: string
  onNewTemplateNameChange: (v: string) => void
  newTemplateCategory: TemplateCategory
  onNewTemplateCategoryChange: (v: TemplateCategory) => void
  newTemplateLanguage: string
  onNewTemplateLanguageChange: (v: string) => void
  newTemplateBody: string
  onNewTemplateBodyChange: (v: string) => void
  newTemplateVariableMappings: Record<number, string>
  onNewTemplateVariableMappingChange: (index: number, field: string) => void
  creatingTemplate: boolean
  templateCreateError: string | null
  templateCreateNotice: string | null
  onCreateTemplate: () => void
  onDeleteTemplate: () => void
  deletingTemplate: boolean
  templateDeleteError: string | null
}

// Selettore/creazione template APPROVED riutilizzato sia dal pannello "nuova
// conversazione" sia dal composer a finestra 24h chiusa.
function TemplatePicker({
  templates,
  templatesLoading,
  templatesError,
  selectedTemplateName,
  templateParams,
  onSelectTemplate,
  onTemplateParamChange,
  showNewTemplateForm,
  onToggleNewTemplateForm,
  newTemplateName,
  onNewTemplateNameChange,
  newTemplateCategory,
  onNewTemplateCategoryChange,
  newTemplateLanguage,
  onNewTemplateLanguageChange,
  newTemplateBody,
  onNewTemplateBodyChange,
  newTemplateVariableMappings,
  onNewTemplateVariableMappingChange,
  creatingTemplate,
  templateCreateError,
  templateCreateNotice,
  onCreateTemplate,
  onDeleteTemplate,
  deletingTemplate,
  templateDeleteError,
}: TemplatePickerState) {
  const selectedTemplate = templates.find((t) => t.name === selectedTemplateName) ?? null
  const selectedTemplateMappingByIndex = new Map((selectedTemplate?.variableMappings ?? []).map((m) => [m.paramIndex, m.field]))
  const newTemplatePlaceholderIndices = detectPlaceholderIndices(newTemplateBody)

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
        <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
          Template
        </label>
        {templatesLoading && <span className="ui-kicker">Caricamento template…</span>}
        {templatesError && <div style={errorBoxStyle('error')}>{templatesError}</div>}
        {!templatesLoading && !templatesError && (
          <select className="ui-input" value={selectedTemplateName} onChange={(e) => onSelectTemplate(e.target.value)} required>
            <option value="" disabled>
              Seleziona un template…
            </option>
            {templates.map((t) => (
              <option key={t.name} value={t.name} disabled={t.status !== 'APPROVED'}>
                {t.name} · {t.status}
                {t.status !== 'APPROVED' ? ' (non ancora approvato da Meta)' : ''}
              </option>
            ))}
          </select>
        )}
        {selectedTemplate && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <span
              className="ui-pill"
              style={{
                alignSelf: 'flex-start',
                background:
                  selectedTemplate.status === 'APPROVED' ? 'var(--ui-foam)' : selectedTemplate.status === 'REJECTED' ? '#fdecea' : '#fdf3d8',
                color:
                  selectedTemplate.status === 'APPROVED' ? 'var(--ui-forest-dark)' : selectedTemplate.status === 'REJECTED' ? '#8a1f11' : '#7a5c00',
              }}
            >
              {selectedTemplate.status}
            </span>

            <button
              type="button"
              onClick={onDeleteTemplate}
              disabled={deletingTemplate}
              className="ui-btn ui-btn-secondary"
              style={{ borderColor: 'var(--ui-destructive-action)', color: 'var(--ui-destructive-action)', opacity: deletingTemplate ? 0.6 : 1, padding: '0.3rem 0.7rem', fontSize: '0.85rem' }}
            >
              {deletingTemplate ? 'Eliminazione…' : 'Elimina template'}
            </button>
          </div>
        )}

        {templateDeleteError && <div style={errorBoxStyle('error')}>{templateDeleteError}</div>}

        {selectedTemplate && extractTemplateBodyText(selectedTemplate.components) && (
          <div className="ui-card" style={{ padding: '0.75rem 0.9rem', background: 'var(--ui-foam)' }}>
            <p className="ui-kicker" style={{ margin: '0 0 0.35rem', color: 'var(--ui-steel)' }}>
              Anteprima
            </p>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
              {renderTemplatePreview(extractTemplateBodyText(selectedTemplate.components)!, templateParams)}
            </p>
          </div>
        )}
      </div>

      {templateParams.map((value, i) => {
        const mappedField = selectedTemplateMappingByIndex.get(i + 1)
        return (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
              Valore {i + 1}
              {mappedField && mappedField !== 'custom' ? ` · ${VARIABLE_FIELD_LABELS[mappedField]}, precompilato` : ''}
            </label>
            <input type="text" value={value} onChange={(e) => onTemplateParamChange(i, e.target.value)} className="ui-input" />
          </div>
        )
      })}

      <button
        type="button"
        onClick={onToggleNewTemplateForm}
        className="ui-btn ui-btn-secondary"
        style={{ alignSelf: 'flex-start', padding: '0.4rem 0.8rem', fontSize: '0.85rem' }}
      >
        + Crea nuovo template
      </button>

      {showNewTemplateForm && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(8, 28, 21, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 60,
          }}
          onClick={onToggleNewTemplateForm}
        >
          <div
            className="ui-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 480,
              maxWidth: '92vw',
              maxHeight: '88vh',
              overflowY: 'auto',
              padding: '1.5rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.9rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontFamily: 'var(--ui-font-display)', fontWeight: 600, fontSize: '1.05rem', color: 'var(--ui-ink)' }}>
                Crea nuovo template
              </span>
              <button className="ui-btn ui-btn-secondary" onClick={onToggleNewTemplateForm} type="button" style={{ padding: '0.3rem 0.7rem', fontSize: '0.8rem' }}>
                Chiudi
              </button>
            </div>

            {templateCreateError && <div style={errorBoxStyle('error')}>{templateCreateError}</div>}
            {templateCreateNotice && <div style={errorBoxStyle('notice')}>{templateCreateNotice}</div>}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                Nome template
              </label>
              <input
                type="text"
                value={newTemplateName}
                onChange={(e) => onNewTemplateNameChange(e.target.value)}
                className="ui-input"
                placeholder="es. promemoria_appuntamento"
              />
            </div>

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', flex: 1 }}>
                <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                  Categoria
                </label>
                <select
                  className="ui-input"
                  value={newTemplateCategory}
                  onChange={(e) => onNewTemplateCategoryChange(e.target.value as TemplateCategory)}
                >
                  {CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', flex: 1 }}>
                <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                  Lingua
                </label>
                <input
                  type="text"
                  value={newTemplateLanguage}
                  onChange={(e) => onNewTemplateLanguageChange(e.target.value)}
                  className="ui-input"
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                Testo del corpo
              </label>
              <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--ui-steel)' }}>
                Scrivi {'{{1}}'}, {'{{2}}'}… nei punti del testo che cambiano per ogni destinatario, es. "Ciao {'{{1}}'}, …" per il nome. Sotto ogni numero scegli a cosa corrisponde: se scegli "Nome contatto" verrà inserito da solo quando invii, senza doverlo scrivere a mano ogni volta.
              </p>
              <textarea
                value={newTemplateBody}
                onChange={(e) => onNewTemplateBodyChange(e.target.value)}
                className="ui-input"
                rows={4}
                placeholder="es. Ciao {{1}}, ti ricordiamo l'appuntamento di domani."
              />
            </div>

            {newTemplatePlaceholderIndices.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                  A cosa corrisponde ogni variabile
                </label>
                {newTemplatePlaceholderIndices.map((index) => (
                  <div key={index} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                    <span style={{ fontFamily: 'var(--ui-font-mono)', fontSize: '0.85rem', width: 48, flexShrink: 0 }}>
                      {`{{${index}}}`}
                    </span>
                    <select
                      className="ui-input"
                      value={newTemplateVariableMappings[index] ?? 'custom'}
                      onChange={(e) => onNewTemplateVariableMappingChange(index, e.target.value)}
                      style={{ flex: 1 }}
                    >
                      {VARIABLE_FIELD_OPTIONS.map((field) => (
                        <option key={field} value={field}>
                          {VARIABLE_FIELD_LABELS[field]}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={onCreateTemplate}
              disabled={creatingTemplate || !newTemplateName.trim() || !newTemplateBody.trim()}
              className="ui-btn ui-btn-primary"
              style={{ alignSelf: 'flex-start', opacity: creatingTemplate || !newTemplateName.trim() || !newTemplateBody.trim() ? 0.6 : 1 }}
            >
              {creatingTemplate ? 'Creazione…' : 'Crea template'}
            </button>
          </div>
        </div>
      )}
    </>
  )
}

export default function Inbox() {
  const { teamMember, loading } = useSession()
  // L'etichetta proprietario nella lista/thread ha senso solo per l'admin, che è
  // l'unico a vedere conversazioni di piu' numeri insieme — un consulente vede
  // sempre e solo le proprie, mostrargli il proprio nome ripetuto sarebbe rumore.
  const isAdmin = teamMember?.role === 'admin'
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [deletingConversationId, setDeletingConversationId] = useState<number | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  // Meta a volte rifiuta un invio libero perché la SUA finestra 24h è già chiusa
  // anche se il nostro calcolo locale (basato sull'ultimo inbound caricato) dice
  // ancora aperta — quando succede si forza il passaggio al composer a template
  // invece di lasciare che l'utente riprovi un invio destinato a fallire di nuovo.
  const [windowForcedClosed, setWindowForcedClosed] = useState(false)

  const [showNewConversation, setShowNewConversation] = useState(false)
  const [templates, setTemplates] = useState<Template[]>([])
  const [templatesLoading, setTemplatesLoading] = useState(false)
  const [templatesError, setTemplatesError] = useState<string | null>(null)

  const [contactPhone, setContactPhone] = useState('')
  const [contactName, setContactName] = useState('')
  const [selectedTemplateName, setSelectedTemplateName] = useState('')
  const [templateParams, setTemplateParams] = useState<string[]>([])
  const [creatingConversation, setCreatingConversation] = useState(false)
  const [conversationError, setConversationError] = useState<string | null>(null)

  const [showNewTemplateForm, setShowNewTemplateForm] = useState(false)
  const [newTemplateName, setNewTemplateName] = useState('')
  const [newTemplateCategory, setNewTemplateCategory] = useState<TemplateCategory>('MARKETING')
  const [newTemplateLanguage, setNewTemplateLanguage] = useState('it')
  const [newTemplateBody, setNewTemplateBody] = useState('')
  const [newTemplateVariableMappings, setNewTemplateVariableMappings] = useState<Record<number, string>>({})
  const [creatingTemplate, setCreatingTemplate] = useState(false)
  const [templateCreateError, setTemplateCreateError] = useState<string | null>(null)
  const [templateCreateNotice, setTemplateCreateNotice] = useState<string | null>(null)
  const [deletingTemplate, setDeletingTemplate] = useState(false)
  const [templateDeleteError, setTemplateDeleteError] = useState<string | null>(null)

  // Composer di risposta a finestra 24h chiusa: stessa logica del pannello
  // "nuova conversazione" ma invia DENTRO il thread esistente.
  const [replyTemplateName, setReplyTemplateName] = useState('')
  const [replyTemplateParams, setReplyTemplateParams] = useState<string[]>([])
  const [sendingTemplate, setSendingTemplate] = useState(false)
  const [replyTemplateError, setReplyTemplateError] = useState<string | null>(null)
  const [showReplyNewTemplateForm, setShowReplyNewTemplateForm] = useState(false)
  const [replyNewTemplateName, setReplyNewTemplateName] = useState('')
  const [replyNewTemplateCategory, setReplyNewTemplateCategory] = useState<TemplateCategory>('MARKETING')
  const [replyNewTemplateLanguage, setReplyNewTemplateLanguage] = useState('it')
  const [replyNewTemplateBody, setReplyNewTemplateBody] = useState('')
  const [replyNewTemplateVariableMappings, setReplyNewTemplateVariableMappings] = useState<Record<number, string>>({})
  const [creatingReplyTemplate, setCreatingReplyTemplate] = useState(false)
  const [replyTemplateCreateError, setReplyTemplateCreateError] = useState<string | null>(null)
  const [replyTemplateCreateNotice, setReplyTemplateCreateNotice] = useState<string | null>(null)

  const [now, setNow] = useState(() => Date.now())

  const [windowFilter, setWindowFilter] = useState<WindowFilter>('all')
  const [unreadOnly, setUnreadOnly] = useState(false)
  // Ricerca libera nella lista: filtra le conversazioni per nome contatto o numero
  // (i due campi presenti nel payload della lista). Il match sul telefono ignora
  // spazi/prefissi/segni confrontando solo le cifre, così "349 123" trova "+39 349123…".
  const [search, setSearch] = useState('')
  const [savedViews, setSavedViews] = useState<SavedView[]>(() => loadSavedViews())

  const loadConversations = useCallback(() => {
    fetch('/api/conversations', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : []))
      .then((data: Conversation[]) => setConversations(data))
      .catch(() => setConversations([]))
  }, [])

  // Traccia la conversazione effettivamente selezionata al momento della fetch,
  // così una risposta che arriva dopo che l'utente ha già cambiato conversazione
  // (fetch fuori ordine o semplicemente lenta) non sovrascrive `messages` con
  // il thread sbagliato.
  const activeConversationIdRef = useRef<number | null>(null)
  // Id dell'invio logico in corso: riusato se l'utente ritenta lo STESSO testo sulla stessa conversazione dopo
  // un esito ambiguo, così Zernio non consegna il messaggio due volte (idempotency-key lato server).
  const pendingSendRef = useRef<{ conversationId: number; text: string; id: string } | null>(null)

  const loadMessages = useCallback((conversationId: number) => {
    fetch(`/api/conversations/${conversationId}/messages`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : []))
      .then((data: Message[]) => {
        if (activeConversationIdRef.current !== conversationId) return
        setMessages(data)
      })
      .catch(() => {
        if (activeConversationIdRef.current !== conversationId) return
        setMessages([])
      })
  }, [])

  const loadTemplates = useCallback(() => {
    setTemplatesLoading(true)
    setTemplatesError(null)
    fetch('/api/templates', { credentials: 'include' })
      .then(async (r) => {
        if (r.status === 409) {
          const body = await r.json().catch(() => ({}))
          if (body?.error === 'zernio_profile_not_configured') {
            throw new Error('Il tuo profilo non ha ancora un numero WhatsApp collegato, contatta un admin.')
          }
          throw new Error('Impossibile caricare i template.')
        }
        if (!r.ok) throw new Error('Impossibile caricare i template.')
        return r.json() as Promise<Template[]>
      })
      .then((data) => setTemplates(data))
      .catch((err: Error) => {
        setTemplates([])
        setTemplatesError(err.message)
      })
      .finally(() => setTemplatesLoading(false))
  }, [])

  // Elimina lato Zernio/Meta e rimuove dalla lista locale condivisa dai due
  // TemplatePicker (pannello nuova conversazione + composer risposta a finestra chiusa);
  // pulisce la selezione in entrambi i contesti se il template eliminato era quello scelto.
  async function handleDeleteTemplate(name: string) {
    if (!name) return
    if (!window.confirm(`Eliminare il template "${name}"? Non potrà più essere usato per aprire conversazioni o rispondere fuori finestra.`)) return

    setDeletingTemplate(true)
    setTemplateDeleteError(null)
    try {
      const res = await fetch(`/api/templates/${encodeURIComponent(name)}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `http_${res.status}`)
      }
      setTemplates((prev) => prev.filter((t) => t.name !== name))
      if (selectedTemplateName === name) {
        setSelectedTemplateName('')
        setTemplateParams([])
      }
      if (replyTemplateName === name) {
        setReplyTemplateName('')
        setReplyTemplateParams([])
      }
    } catch (e) {
      setTemplateDeleteError(e instanceof Error ? e.message : String(e))
    } finally {
      setDeletingTemplate(false)
    }
  }

  useEffect(() => {
    loadConversations()
  }, [loadConversations])

  // Auto-refresh ogni 60s: ricarica la lista (nuovi messaggi, pallini non letti) e,
  // se un thread e' aperto, anche i suoi messaggi — senza dover ricaricare la pagina.
  useEffect(() => {
    const interval = setInterval(() => {
      loadConversations()
      if (activeConversationIdRef.current !== null) {
        loadMessages(activeConversationIdRef.current)
      }
    }, 60000)
    return () => clearInterval(interval)
  }, [loadConversations, loadMessages])

  useEffect(() => {
    activeConversationIdRef.current = selectedId
    // Pulisce subito il thread e il draft non inviato: altrimenti, mentre la
    // fetch di loadMessages è in volo, l'header (già aggiornato su selectedId)
    // mostrerebbe il nuovo contatto sopra ai messaggi/bozza del precedente.
    setMessages([])
    setDraft('')
    setSending(false)
    if (selectedId !== null) loadMessages(selectedId)
  }, [selectedId, loadMessages])

  useEffect(() => {
    if (showNewConversation) {
      loadTemplates()
    }
  }, [showNewConversation, loadTemplates])

  // Timer finestra 24h: si aggiorna ogni minuto per far scattare il badge e
  // lo switch del composer senza bisogno di ricaricare i messaggi.
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(interval)
  }, [])

  const selectedTemplate = templates.find((t) => t.name === selectedTemplateName) ?? null

  function openNewConversationPanel() {
    setContactPhone('')
    setContactName('')
    setSelectedTemplateName('')
    setTemplateParams([])
    setConversationError(null)
    setShowNewTemplateForm(false)
    setNewTemplateName('')
    setNewTemplateCategory('MARKETING')
    setNewTemplateLanguage('it')
    setNewTemplateBody('')
    setTemplateCreateError(null)
    setTemplateCreateNotice(null)
    setShowNewConversation(true)
  }

  function closeNewConversationPanel() {
    setShowNewConversation(false)
  }

  function handleSelectTemplate(name: string) {
    setSelectedTemplateName(name)
    const template = templates.find((t) => t.name === name)
    const count = template ? countTemplateParams(template.components) : 0
    const fallback = count === 0 && template && !extractTemplateBodyText(template.components) ? 1 : count
    setTemplateParams(
      autoFillParamsFromMappings(template?.variableMappings, fallback, { name: contactName, phone: contactPhone }),
    )
  }

  function handleTemplateParamChange(index: number, value: string) {
    setTemplateParams((prev) => {
      const next = [...prev]
      next[index] = value
      return next
    })
  }

  function handleNewTemplateVariableMappingChange(index: number, field: string) {
    setNewTemplateVariableMappings((prev) => ({ ...prev, [index]: field }))
  }

  // Chiudendo il modale di creazione (backdrop o Chiudi) pulisce anche la bozza,
  // altrimenti riappare a metà compilata la prossima volta che si riapre (bug
  // trovato in review: prima solo l'apertura dell'intero pannello resettava).
  function toggleNewTemplateForm() {
    setShowNewTemplateForm((prev) => {
      const next = !prev
      if (!next) {
        setNewTemplateName('')
        setNewTemplateCategory('MARKETING')
        setNewTemplateLanguage('it')
        setNewTemplateBody('')
        setNewTemplateVariableMappings({})
        setTemplateCreateError(null)
        setTemplateCreateNotice(null)
      }
      return next
    })
  }

  async function handleCreateTemplate() {
    if (!newTemplateName.trim() || !newTemplateBody.trim() || creatingTemplate) return

    setCreatingTemplate(true)
    setTemplateCreateError(null)
    setTemplateCreateNotice(null)
    try {
      const variableMappings = detectPlaceholderIndices(newTemplateBody.trim())
        .map((paramIndex) => ({ paramIndex, field: newTemplateVariableMappings[paramIndex] ?? 'custom' }))
        .filter((m) => m.field !== 'custom')

      const res = await fetch('/api/templates', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newTemplateName.trim(),
          category: newTemplateCategory,
          language: newTemplateLanguage.trim() || 'it',
          bodyText: newTemplateBody.trim(),
          variableMappings,
        }),
      })

      if (res.status === 409) {
        const body = await res.json().catch(() => ({}))
        if (body?.error === 'zernio_profile_not_configured') {
          throw new Error('Il tuo profilo non ha ancora un numero WhatsApp collegato, contatta un admin.')
        }
        throw new Error('Impossibile creare il template.')
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body?.error ?? 'Impossibile creare il template.')
      }

      setTemplateCreateNotice(
        'Template creato, in attesa di approvazione Meta (fino a 24h). Non ancora utilizzabile per aprire una nuova conversazione.',
      )
      setNewTemplateName('')
      setNewTemplateBody('')
      setNewTemplateVariableMappings({})
      loadTemplates()
    } catch (err) {
      setTemplateCreateError(err instanceof Error ? err.message : 'Impossibile creare il template.')
    } finally {
      setCreatingTemplate(false)
    }
  }

  async function handleCreateConversation(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!contactPhone.trim() || !selectedTemplateName || creatingConversation) return

    setCreatingConversation(true)
    setConversationError(null)
    try {
      const res = await fetch('/api/conversations', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contactPhone: contactPhone.trim(),
          contactName: contactName.trim() || undefined,
          templateName: selectedTemplateName,
          templateLanguage: selectedTemplate?.language ?? 'it',
          templateParams: templateParams.length > 0 ? templateParams : undefined,
        }),
      })

      if (res.status === 201) {
        const createdRaw: Conversation = await res.json()
        // Il server risponde con { id, contact, lastMessageAt } soltanto:
        // normalizziamo qui i campi mancanti allo stesso shape del GET, altrimenti
        // lastInboundMessageAt undefined fa sparire la conversazione
        // appena creata da filteredConversations se windowFilter è attivo.
        const created: Conversation = {
          ...createdRaw,
          lastInboundMessageAt: createdRaw.lastInboundMessageAt ?? null,
          hasUnread: false,
        }
        setConversations((prev) => [created, ...prev.filter((c) => c.id !== created.id)])
        setSelectedId(created.id)
        setShowNewConversation(false)
        return
      }

      const body = await res.json().catch(() => ({}))
      if (res.status === 409 && body?.error === 'zernio_profile_not_configured') {
        throw new Error('Il tuo profilo non ha ancora un numero WhatsApp collegato, contatta un admin.')
      }
      throw new Error((typeof body.message === 'string' && body.message) || body?.error || 'Impossibile avviare la conversazione.')
    } catch (err) {
      setConversationError(err instanceof Error ? err.message : 'Impossibile avviare la conversazione.')
    } finally {
      setCreatingConversation(false)
    }
  }

  async function handleSend(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!draft.trim() || selectedId === null || sending) return

    const targetConversationId = selectedId
    setSending(true)
    setSendError(null)
    try {
      const text = draft.trim()
      const pending = pendingSendRef.current
      const clientMessageId =
        pending && pending.conversationId === targetConversationId && pending.text === text ? pending.id : crypto.randomUUID()
      pendingSendRef.current = { conversationId: targetConversationId, text, id: clientMessageId }
      const res = await fetch(`/api/conversations/${targetConversationId}/messages`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, clientMessageId }),
      })

      if (res.ok) {
        pendingSendRef.current = null
        const created: Message = await res.json()
        // Se l'utente ha cambiato conversazione mentre l'invio era in corso,
        // non iniettare il messaggio nel thread ora visualizzato: la prossima
        // loadMessages(targetConversationId) lo recupererà quando si torna lì.
        if (activeConversationIdRef.current === targetConversationId) {
          setMessages((prev) => [...prev, created])
          setDraft('')
        }
        loadConversations()
        return
      }

      // Prima questo errore spariva nel nulla (nessun catch, nessun messaggio):
      // capitava quando il client pensava la finestra 24h ancora aperta ma Meta
      // la rifiutava comunque (calcolo nostro leggermente sfasato dal reale) — il
      // messaggio inglese grezzo di Meta arrivava fino all'utente senza traduzione
      // o, peggio, l'invio falliva senza che si vedesse nulla in UI.
      const body = await res.json().catch(() => ({}))
      const serverMessage = typeof body.message === 'string' ? body.message : ''
      // Il server ora traduce già l'errore Zernio in italiano (describeZernioSendError):
      // lo mostriamo così com'è. Sulla finestra 24h scaduta forziamo anche la UI a
      // proporre l'invio template (codice Meta 131047 o testo che parla di 24 ore).
      if (body.error === 'zernio_error' && (body.code === '131047' || /24 ore|24-hour/i.test(serverMessage))) {
        setWindowForcedClosed(true)
      }
      throw new Error(serverMessage || (typeof body.error === 'string' ? body.error : `HTTP ${res.status}`))
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Invio fallito.')
    } finally {
      setSending(false)
    }
  }

  const selectedConversation = conversations.find((c) => c.id === selectedId) ?? null

  // Finestra 24h Meta: calcolata dal messaggio inbound più recente già caricato
  // nel thread, nessuna fetch aggiuntiva.
  const lastInboundMessage = [...messages].reverse().find((m) => m.direction === 'inbound') ?? null
  const windowDeadline = lastInboundMessage ? new Date(lastInboundMessage.createdAt).getTime() + WINDOW_MS : null
  const windowOpen = !windowForcedClosed && (windowDeadline === null ? true : now < windowDeadline)
  const msRemaining = windowDeadline !== null ? windowDeadline - now : 0
  const hoursRemaining = Math.max(0, Math.floor(msRemaining / (60 * 60 * 1000)))
  const minutesRemaining = Math.max(0, Math.floor((msRemaining % (60 * 60 * 1000)) / (60 * 1000)))

  const threadWindowStatus = lastInboundMessage ? getWindowStatus(lastInboundMessage.createdAt, now) : null

  const replySelectedTemplate = templates.find((t) => t.name === replyTemplateName) ?? null

  useEffect(() => {
    setReplyTemplateName('')
    setReplyTemplateParams([])
    setReplyTemplateError(null)
    setShowReplyNewTemplateForm(false)
    setReplyNewTemplateName('')
    setReplyNewTemplateCategory('MARKETING')
    setReplyNewTemplateLanguage('it')
    setReplyNewTemplateBody('')
    setReplyNewTemplateVariableMappings({})
    setReplyTemplateCreateError(null)
    setReplyTemplateCreateNotice(null)
    setSendError(null)
    setWindowForcedClosed(false)
  }, [selectedId])

  useEffect(() => {
    if (selectedConversation && lastInboundMessage && !windowOpen) loadTemplates()
  }, [selectedConversation, lastInboundMessage, windowOpen, loadTemplates])

  function handleSelectReplyTemplate(name: string) {
    setReplyTemplateName(name)
    const template = templates.find((t) => t.name === name)
    const count = template ? countTemplateParams(template.components) : 0
    const fallback = count === 0 && template && !extractTemplateBodyText(template.components) ? 1 : count
    setReplyTemplateParams(
      autoFillParamsFromMappings(template?.variableMappings, fallback, selectedConversation?.contact ?? null),
    )
  }

  function handleReplyTemplateParamChange(index: number, value: string) {
    setReplyTemplateParams((prev) => {
      const next = [...prev]
      next[index] = value
      return next
    })
  }

  function handleReplyNewTemplateVariableMappingChange(index: number, field: string) {
    setReplyNewTemplateVariableMappings((prev) => ({ ...prev, [index]: field }))
  }

  function toggleReplyNewTemplateForm() {
    setShowReplyNewTemplateForm((prev) => {
      const next = !prev
      if (!next) {
        setReplyNewTemplateName('')
        setReplyNewTemplateCategory('MARKETING')
        setReplyNewTemplateLanguage('it')
        setReplyNewTemplateBody('')
        setReplyNewTemplateVariableMappings({})
        setReplyTemplateCreateError(null)
        setReplyTemplateCreateNotice(null)
      }
      return next
    })
  }

  async function handleCreateReplyTemplate() {
    if (!replyNewTemplateName.trim() || !replyNewTemplateBody.trim() || creatingReplyTemplate) return

    setCreatingReplyTemplate(true)
    setReplyTemplateCreateError(null)
    setReplyTemplateCreateNotice(null)
    try {
      const variableMappings = detectPlaceholderIndices(replyNewTemplateBody.trim())
        .map((paramIndex) => ({ paramIndex, field: replyNewTemplateVariableMappings[paramIndex] ?? 'custom' }))
        .filter((m) => m.field !== 'custom')

      const res = await fetch('/api/templates', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: replyNewTemplateName.trim(),
          category: replyNewTemplateCategory,
          language: replyNewTemplateLanguage.trim() || 'it',
          bodyText: replyNewTemplateBody.trim(),
          variableMappings,
        }),
      })

      if (res.status === 409) {
        const body = await res.json().catch(() => ({}))
        if (body?.error === 'zernio_profile_not_configured') {
          throw new Error('Il tuo profilo non ha ancora un numero WhatsApp collegato, contatta un admin.')
        }
        throw new Error('Impossibile creare il template.')
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body?.error ?? 'Impossibile creare il template.')
      }

      setReplyTemplateCreateNotice(
        'Template creato, in attesa di approvazione Meta (fino a 24h). Non ancora utilizzabile per riscrivere al contatto.',
      )
      setReplyNewTemplateName('')
      setReplyNewTemplateBody('')
      setReplyNewTemplateVariableMappings({})
      loadTemplates()
    } catch (err) {
      setReplyTemplateCreateError(err instanceof Error ? err.message : 'Impossibile creare il template.')
    } finally {
      setCreatingReplyTemplate(false)
    }
  }

  async function handleSendTemplateReply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!replyTemplateName || selectedId === null || sendingTemplate) return

    const targetConversationId = selectedId
    setSendingTemplate(true)
    setReplyTemplateError(null)
    try {
      const res = await fetch(`/api/conversations/${targetConversationId}/messages`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateName: replyTemplateName,
          templateLanguage: replySelectedTemplate?.language ?? 'it',
          templateParams: replyTemplateParams.length > 0 ? replyTemplateParams : undefined,
        }),
      })

      if (res.status === 201) {
        const created: Message = await res.json()
        // Stessa guardia di handleSend: evita di iniettare il messaggio nel
        // thread sbagliato se l'utente ha già cambiato conversazione.
        if (activeConversationIdRef.current === targetConversationId) {
          setMessages((prev) => [...prev, created])
          setReplyTemplateName('')
          setReplyTemplateParams([])
        }
        loadConversations()
        return
      }

      const body = await res.json().catch(() => ({}))
      throw new Error((typeof body.message === 'string' && body.message) || body?.error || 'Impossibile inviare il template.')
    } catch (err) {
      setReplyTemplateError(err instanceof Error ? err.message : 'Impossibile inviare il template.')
    } finally {
      setSendingTemplate(false)
    }
  }

  async function handleDeleteConversation(conversation: Conversation) {
    if (deletingConversationId !== null) return
    if (
      !window.confirm(
        `Eliminare la conversazione con ${conversation.contact.name}? I messaggi andranno persi definitivamente.`,
      )
    ) {
      return
    }
    setDeletingConversationId(conversation.id)
    try {
      const res = await fetch(`/api/conversations/${conversation.id}`, { method: 'DELETE', credentials: 'include' })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body?.error ?? `http_${res.status}`)
      }
      setConversations((prev) => prev.filter((c) => c.id !== conversation.id))
      if (selectedId === conversation.id) setSelectedId(null)
    } catch (e) {
      window.alert(`Impossibile eliminare la conversazione: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setDeletingConversationId(null)
    }
  }

  const searchQuery = search.trim().toLowerCase()
  const searchDigits = searchQuery.replace(/\D/g, '')

  const filteredConversations = conversations.filter((c) => {
    if (searchQuery) {
      const nameMatch = (c.contact.name ?? '').toLowerCase().includes(searchQuery)
      const phoneMatch = searchDigits.length > 0 && (c.contact.phone ?? '').replace(/\D/g, '').includes(searchDigits)
      if (!nameMatch && !phoneMatch) return false
    }
    if (windowFilter !== 'all' && getWindowStatus(c.lastInboundMessageAt, now) !== windowFilter) return false
    if (unreadOnly && !c.hasUnread) return false
    return true
  })

  function applyView(view: SavedView) {
    setWindowFilter(view.windowFilter)
  }

  function handleSaveView() {
    const name = window.prompt('Nome della vista (es. "Nuovi da Skool", "In scadenza")')
    if (!name || !name.trim()) return

    const newView: SavedView = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: name.trim(),
      windowFilter,
    }

    setSavedViews((prev) => {
      const next = [...prev, newView]
      persistSavedViews(next)
      return next
    })
  }

  function handleRemoveView(id: string) {
    setSavedViews((prev) => {
      const next = prev.filter((v) => v.id !== id)
      persistSavedViews(next)
      return next
    })
  }

  if (loading) {
    return (
      <main style={{ fontFamily: 'var(--ui-font-body)', maxWidth: 640, margin: '4rem auto', padding: '0 1.5rem' }}>
        <p className="ui-kicker">Caricamento…</p>
      </main>
    )
  }

  return (
    <div
      style={{
        fontFamily: 'var(--ui-font-body)',
        // 100vh meno l'altezza reale della NavBar globale (App.tsx, ~52px:
        // padding 0.75rem top/bottom + logo 28px), altrimenti la pagina intera
        // scrolla e il composer in fondo al thread richiede scroll per essere raggiunto.
        height: 'calc(100vh - 52px)',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--ui-white)',
      }}
    >
      <header
        className="ui-inbox-header"
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr auto 1fr',
          alignItems: 'center',
          padding: '0.85rem 1.5rem',
          borderBottom: 'var(--ui-border-hairline)',
        }}
      >
        <div />

        <span className="ui-kicker ui-inbox-header-name">{teamMember?.name ?? ''}</span>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className="ui-btn ui-btn-primary ui-inbox-header-new-btn" onClick={openNewConversationPanel}>
            + Nuova conversazione
          </button>
        </div>
      </header>

      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        <aside
          className={`ui-inbox-aside${selectedId !== null ? ' ui-hide-mobile' : ''}`}
          style={{
            width: 320,
            flexShrink: 0,
            borderRight: 'var(--ui-border-hairline)',
            overflowY: 'auto',
            padding: '0.75rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.5rem',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', paddingBottom: '0.5rem', borderBottom: 'var(--ui-border-hairline)', marginBottom: '0.25rem' }}>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <span aria-hidden style={{ position: 'absolute', left: '0.5rem', color: 'var(--ui-steel)', fontSize: '0.8rem', pointerEvents: 'none' }}>
                🔍
              </span>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cerca per nome o numero…"
                aria-label="Cerca conversazione"
                className="ui-input"
                style={{ width: '100%', padding: '0.35rem 1.6rem 0.35rem 1.7rem', fontSize: '0.8rem' }}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Azzera ricerca"
                  title="Azzera ricerca"
                  style={{ position: 'absolute', right: '0.45rem', background: 'none', border: 'none', padding: 0, color: 'var(--ui-steel)', fontWeight: 700, lineHeight: 1, cursor: 'pointer', fontSize: '0.95rem' }}
                >
                  ×
                </button>
              )}
            </div>

            {savedViews.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                {savedViews.map((view) => (
                  <span
                    key={view.id}
                    className="ui-pill"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.72rem', padding: '0.15rem 0.5rem' }}
                  >
                    <button
                      type="button"
                      onClick={() => applyView(view)}
                      style={{ background: 'none', border: 'none', padding: 0, margin: 0, font: 'inherit', color: 'inherit', cursor: 'pointer' }}
                    >
                      {view.name}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveView(view.id)}
                      aria-label={`Rimuovi vista ${view.name}`}
                      title="Rimuovi vista"
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        margin: 0,
                        color: 'var(--ui-steel)',
                        fontWeight: 700,
                        lineHeight: 1,
                        cursor: 'pointer',
                        font: 'inherit',
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', gap: '0.35rem' }}>
              <select
                value={windowFilter}
                onChange={(e) => setWindowFilter(e.target.value as WindowFilter)}
                className="ui-input"
                style={{ flex: 1, padding: '0.3rem 0.4rem', fontSize: '0.75rem' }}
              >
                <option value="all">Qualsiasi finestra</option>
                <option value="open">Aperta</option>
                <option value="closing_soon">In scadenza</option>
                <option value="closed">Scaduta</option>
              </select>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.75rem', color: 'var(--ui-steel)', cursor: 'pointer' }}>
              <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
              Solo da leggere (risposta ricevuta)
            </label>

            <button
              type="button"
              onClick={handleSaveView}
              className="ui-btn ui-btn-secondary"
              style={{ fontSize: '0.72rem', padding: '0.3rem 0.5rem', alignSelf: 'flex-start' }}
            >
              + Salva vista
            </button>
          </div>

          {filteredConversations.length === 0 && (
            <p className="ui-kicker" style={{ padding: '1rem' }}>
              {conversations.length === 0 ? 'Nessuna conversazione' : 'Nessuna conversazione corrisponde al filtro'}
            </p>
          )}
          {filteredConversations.map((c) => {
            const isSelected = c.id === selectedId
            const windowStatus = getWindowStatus(c.lastInboundMessageAt, now)
            const remainingLabel = hoursRemainingLabel(c.lastInboundMessageAt, now)
            return (
              <button
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                className="ui-card"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '0.75rem 0.9rem',
                  cursor: 'pointer',
                  font: 'inherit',
                  border: isSelected ? '1px solid var(--ui-accent)' : 'var(--ui-border-hairline)',
                  boxShadow: 'none',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', minWidth: 0 }}>
                    {windowStatus !== null && (
                      <span
                        title={WINDOW_STATUS_LABEL[windowStatus]}
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          flexShrink: 0,
                          background: WINDOW_STATUS_COLOR[windowStatus],
                        }}
                      />
                    )}
                    <span style={{ fontWeight: 600, color: 'var(--ui-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {c.contact.name}
                    </span>
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexShrink: 0 }}>
                    {c.lastMessageAt && (
                      <span className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                        {new Date(c.lastMessageAt).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                      </span>
                    )}
                    {c.hasUnread && (
                      <span
                        title="Da leggere: il contatto ha risposto"
                        style={{ width: 9, height: 9, borderRadius: '50%', background: '#3b82f6', flexShrink: 0 }}
                      />
                    )}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.3rem', flexWrap: 'wrap' }}>
                  <span className="ui-kicker" style={{ color: 'var(--ui-steel)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                    {c.contact.phone}
                  </span>
                  {isAdmin && (
                    <span className="ui-owner-tag" title={`Numero di ${c.ownerName}`}>
                      {c.ownerName.split(' ')[0]}
                    </span>
                  )}
                  {remainingLabel && (
                    <span
                      className="ui-kicker"
                      style={{
                        color: windowStatus === 'closing_soon' ? '#7a5c00' : 'var(--ui-steel)',
                        fontSize: '0.65rem',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {remainingLabel}
                    </span>
                  )}
                </div>
              </button>
            )
          })}
        </aside>

        <section
          className={`ui-inbox-thread${selectedId === null ? ' ui-hide-mobile' : ''}`}
          style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}
        >
          {!selectedConversation ? (
            <div className="ui-kicker" style={{ margin: 'auto', color: 'var(--ui-steel)' }}>
              Seleziona una conversazione
            </div>
          ) : (
            <>
              <div
                style={{
                  flexShrink: 0,
                  padding: '0.85rem 1.5rem',
                  borderBottom: 'var(--ui-border-hairline)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-secondary ui-back-button"
                    onClick={() => setSelectedId(null)}
                    style={{ padding: '0.3rem 0.6rem', fontSize: '0.8rem', marginRight: '0.3rem' }}
                  >
                    ← Indietro
                  </button>
                  {threadWindowStatus !== null && (
                    <span
                      title={WINDOW_STATUS_LABEL[threadWindowStatus]}
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: WINDOW_STATUS_COLOR[threadWindowStatus],
                      }}
                    />
                  )}
                  <span style={{ fontWeight: 600, color: 'var(--ui-ink)' }}>{selectedConversation.contact.name}</span>
                  <span className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                    {selectedConversation.contact.phone}
                  </span>
                  {isAdmin && (
                    <span className="ui-owner-tag" title={`Numero di ${selectedConversation.ownerName}`}>
                      {selectedConversation.ownerName.split(' ')[0]}
                    </span>
                  )}
                </div>

                {!lastInboundMessage && <span className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>In attesa di una risposta del contatto</span>}

                {threadWindowStatus === 'open' && (
                  <span className="ui-pill" style={{ background: 'var(--ui-foam)', color: 'var(--ui-forest-dark)' }}>
                    Finestra aperta · scade tra {hoursRemaining}h {minutesRemaining}m
                  </span>
                )}

                {threadWindowStatus === 'closing_soon' && (
                  <span className="ui-pill" style={{ background: '#fdf3d8', color: '#7a5c00' }}>
                    Finestra in scadenza · scade tra {hoursRemaining}h {minutesRemaining}m
                  </span>
                )}

                {threadWindowStatus === 'closed' && (
                  <span className="ui-pill" style={{ background: '#fdecea', color: '#8a1f11' }}>
                    Finestra scaduta · serve un template per riscrivere
                  </span>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    className="ui-btn-soft ui-btn-soft-danger"
                    disabled={deletingConversationId === selectedConversation.id}
                    onClick={() => handleDeleteConversation(selectedConversation)}
                    title="Elimina questa conversazione e tutti i suoi messaggi"
                    style={{ opacity: deletingConversationId === selectedConversation.id ? 0.6 : 1 }}
                  >
                    {deletingConversationId === selectedConversation.id ? 'Eliminazione…' : 'Elimina'}
                  </button>
                )}
              </div>

              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  padding: '1.25rem 1.5rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.6rem',
                }}
              >
                {messages.map((m) => {
                  const isOutbound = m.direction === 'outbound'
                  const failed = isOutbound && m.status === 'failed'
                  return (
                    <div
                      key={m.id}
                      style={{
                        alignSelf: isOutbound ? 'flex-end' : 'flex-start',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: isOutbound ? 'flex-end' : 'flex-start',
                        gap: '0.2rem',
                        maxWidth: '70%',
                      }}
                    >
                      <div
                        style={{
                          background: isOutbound ? 'var(--ui-accent)' : 'var(--ui-foam)',
                          color: isOutbound ? 'var(--ui-white)' : 'var(--ui-ink)',
                          padding: '0.6rem 0.9rem',
                          borderRadius: 'var(--ui-radius-card)',
                          // Bolla non recapitata: bordo rosso tenue per distinguerla subito.
                          border: failed ? '1px solid #f3b4ab' : undefined,
                        }}
                      >
                        {m.attachmentUrl && m.attachmentType && (
                          <div style={{ marginBottom: m.body ? '0.4rem' : 0 }}>
                            <MessageAttachment type={m.attachmentType} url={m.attachmentUrl} />
                          </div>
                        )}
                        {m.body && <div>{m.body}</div>}
                        <div
                          className="ui-kicker"
                          style={{
                            marginTop: '0.3rem',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.4rem',
                            justifyContent: isOutbound ? 'flex-end' : 'flex-start',
                            color: isOutbound ? 'rgba(255,255,255,0.75)' : 'var(--ui-steel)',
                          }}
                        >
                          <span>
                            {new Date(m.createdAt).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                          </span>
                          {isOutbound && <MessageStatusTicks status={m.status} />}
                        </div>
                      </div>
                      {failed && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '0.3rem',
                            color: '#8a1f11',
                            fontSize: '0.78rem',
                            lineHeight: 1.35,
                            textAlign: 'right',
                          }}
                        >
                          <span aria-hidden>⚠</span>
                          <span>{m.statusDetail ? m.statusDetail : 'Messaggio non recapitato da WhatsApp.'}</span>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              {windowOpen ? (
                <div style={{ flexShrink: 0, borderTop: 'var(--ui-border-hairline)' }}>
                  {sendError && <div style={{ ...errorBoxStyle('error'), margin: '0.6rem 1.5rem 0' }}>{sendError}</div>}
                  <form onSubmit={handleSend} style={{ display: 'flex', gap: '0.6rem', padding: '0.85rem 1.5rem' }}>
                    <input
                      type="text"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder="Scrivi un messaggio…"
                      className="ui-input"
                      style={{ flex: 1 }}
                    />
                    <button type="submit" disabled={sending || !draft.trim()} className="ui-btn ui-btn-primary" style={{ opacity: sending || !draft.trim() ? 0.6 : 1 }}>
                      Invia
                    </button>
                  </form>
                </div>
              ) : (
                <form
                  onSubmit={handleSendTemplateReply}
                  style={{
                    flexShrink: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.9rem',
                    padding: '0.85rem 1.5rem 1.1rem',
                    borderTop: 'var(--ui-border-hairline)',
                    maxHeight: '45vh',
                    overflowY: 'auto',
                  }}
                >
                  {replyTemplateError && <div style={errorBoxStyle('error')}>{replyTemplateError}</div>}

                  <TemplatePicker
                    templates={templates}
                    templatesLoading={templatesLoading}
                    templatesError={templatesError}
                    selectedTemplateName={replyTemplateName}
                    templateParams={replyTemplateParams}
                    onSelectTemplate={handleSelectReplyTemplate}
                    onTemplateParamChange={handleReplyTemplateParamChange}
                    showNewTemplateForm={showReplyNewTemplateForm}
                    onToggleNewTemplateForm={toggleReplyNewTemplateForm}
                    newTemplateName={replyNewTemplateName}
                    onNewTemplateNameChange={setReplyNewTemplateName}
                    newTemplateCategory={replyNewTemplateCategory}
                    onNewTemplateCategoryChange={setReplyNewTemplateCategory}
                    newTemplateLanguage={replyNewTemplateLanguage}
                    onNewTemplateLanguageChange={setReplyNewTemplateLanguage}
                    newTemplateBody={replyNewTemplateBody}
                    onNewTemplateBodyChange={setReplyNewTemplateBody}
                    newTemplateVariableMappings={replyNewTemplateVariableMappings}
                    onNewTemplateVariableMappingChange={handleReplyNewTemplateVariableMappingChange}
                    creatingTemplate={creatingReplyTemplate}
                    templateCreateError={replyTemplateCreateError}
                    templateCreateNotice={replyTemplateCreateNotice}
                    onCreateTemplate={handleCreateReplyTemplate}
                    onDeleteTemplate={() => handleDeleteTemplate(replyTemplateName)}
                    deletingTemplate={deletingTemplate}
                    templateDeleteError={templateDeleteError}
                  />

                  <button
                    type="submit"
                    disabled={sendingTemplate || !replyTemplateName}
                    className="ui-btn ui-btn-primary"
                    style={{ opacity: sendingTemplate || !replyTemplateName ? 0.6 : 1, alignSelf: 'flex-start' }}
                  >
                    {sendingTemplate ? 'Invio…' : 'Invia template'}
                  </button>
                </form>
              )}
            </>
          )}
        </section>
      </div>

      {showNewConversation && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(8, 28, 21, 0.45)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'flex-end',
            zIndex: 50,
          }}
          onClick={closeNewConversationPanel}
        >
          <div
            className="ui-card ui-card-static"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 420,
              maxWidth: '100%',
              height: '100vh',
              overflowY: 'auto',
              borderRadius: 0,
              padding: '1.5rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '1rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontFamily: 'var(--ui-font-display)', fontWeight: 600, fontSize: '1.1rem', color: 'var(--ui-ink)' }}>
                Nuova conversazione
              </span>
              <button className="ui-btn ui-btn-secondary" onClick={closeNewConversationPanel} type="button">
                Chiudi
              </button>
            </div>

            {conversationError && (
              <div
                style={{
                  background: '#fdecea',
                  color: '#8a1f11',
                  border: '1px solid #f3b4ab',
                  borderRadius: 'var(--ui-radius-card)',
                  padding: '0.65rem 0.85rem',
                  fontSize: '0.9rem',
                }}
              >
                {conversationError}
              </div>
            )}

            <form onSubmit={handleCreateConversation} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                  Telefono contatto
                </label>
                <input
                  type="text"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="+39..."
                  className="ui-input"
                  required
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <label className="ui-kicker" style={{ color: 'var(--ui-steel)' }}>
                  Nome contatto (opzionale)
                </label>
                <input
                  type="text"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                  placeholder="Nome e cognome"
                  className="ui-input"
                />
              </div>

              <TemplatePicker
                templates={templates}
                templatesLoading={templatesLoading}
                templatesError={templatesError}
                selectedTemplateName={selectedTemplateName}
                templateParams={templateParams}
                onSelectTemplate={handleSelectTemplate}
                onTemplateParamChange={handleTemplateParamChange}
                showNewTemplateForm={showNewTemplateForm}
                onToggleNewTemplateForm={toggleNewTemplateForm}
                newTemplateName={newTemplateName}
                onNewTemplateNameChange={setNewTemplateName}
                newTemplateCategory={newTemplateCategory}
                onNewTemplateCategoryChange={setNewTemplateCategory}
                newTemplateLanguage={newTemplateLanguage}
                onNewTemplateLanguageChange={setNewTemplateLanguage}
                newTemplateBody={newTemplateBody}
                onNewTemplateBodyChange={setNewTemplateBody}
                newTemplateVariableMappings={newTemplateVariableMappings}
                onNewTemplateVariableMappingChange={handleNewTemplateVariableMappingChange}
                creatingTemplate={creatingTemplate}
                templateCreateError={templateCreateError}
                templateCreateNotice={templateCreateNotice}
                onCreateTemplate={handleCreateTemplate}
                onDeleteTemplate={() => handleDeleteTemplate(selectedTemplateName)}
                deletingTemplate={deletingTemplate}
                templateDeleteError={templateDeleteError}
              />

              <button
                type="submit"
                disabled={creatingConversation || !contactPhone.trim() || !selectedTemplateName}
                className="ui-btn ui-btn-primary"
                style={{
                  opacity: creatingConversation || !contactPhone.trim() || !selectedTemplateName ? 0.6 : 1,
                }}
              >
                {creatingConversation ? 'Avvio…' : 'Avvia conversazione'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
