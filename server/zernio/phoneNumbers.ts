// Wrapper per elencare i numeri WhatsApp del tuo account Zernio (per collegarli a una persona).
//
// v2: GET /phone-numbers elenca SOLO i numeri acquistati/portati su Zernio (+ la sandbox condivisa);
// i numeri WhatsApp collegati da te via Embedded Signup sono account: GET /accounts?platform=whatsapp.
// La risposta di listPhoneNumbers() mantiene la forma storica { numbers, connected, sandbox } usata
// dalla UI (client/src/pages/Team.tsx), così la UI non cambia.
import { zernioList } from './http'

export type ZernioProvisionedPhoneNumber = {
  _id: string
  phoneNumber: string
  country: string | null
  status: string
  registrantName: string | null
  monthlyCents: number
  // Forma storica ({_id, name}) per la UI. In v2 il numero porta solo l'id del profilo: `name` non c'è
  // e la UI ripiega sul numero di telefono come etichetta.
  profileId: { _id: string; name?: string } | null
  socialAccountId?: string
  provisionedAt: string | null
  createdAt: string
}

export type ZernioConnectedPhoneNumber = {
  accountId: string
  phoneNumber: string | null
  displayName: string | null
  profileId: string | null
  connectedAt: string | null
}

export type ZernioSandboxPhoneNumber = {
  accountId: string
  phoneNumber?: string | null
  template?: string
  [key: string]: unknown
}

export type ZernioPhoneNumbersResponse = {
  numbers: ZernioProvisionedPhoneNumber[]
  connected: ZernioConnectedPhoneNumber[]
  sandbox: ZernioSandboxPhoneNumber | null
}

// Forme v2 (da openapi: listPhoneNumbers, listAccounts).
type V2PhoneNumber = {
  id: string
  phoneNumber: string
  status: string
  country: string | null
  profileId: string
  whatsAppAccountId: string | null
  monthlyCents: number
  createdAt: string
  provisionedAt: string | null
}

type V2Account = {
  id: string
  platform: string
  profileId: string
  username: string
  displayName: string | null
  // connected | disconnected | parked: solo i connected possono inviare.
  status?: string
  createdAt: string
}

type V2Sandbox = {
  phoneNumber: string
  accountId: string | null
  template: { name: string; language: string }
}

export async function listPhoneNumbers(): Promise<ZernioPhoneNumbersResponse> {
  const { items: provisioned, last } = await zernioList<V2PhoneNumber>('/phone-numbers', 'GET /phone-numbers fallita')
  const sandbox = (last as unknown as { sandbox?: V2Sandbox | null }).sandbox ?? null

  const { items: whatsappAccounts } = await zernioList<V2Account>('/accounts', 'GET /accounts fallita', {
    platform: 'whatsapp',
  })

  // Un numero acquistato su Zernio compare anche come account WhatsApp: tra i "connected" teniamo
  // solo quelli collegati a mano (Embedded Signup), come faceva v1.
  const provisionedAccountIds = new Set(provisioned.map((n) => n.whatsAppAccountId).filter(Boolean))

  return {
    numbers: provisioned.map((n) => ({
      _id: n.id,
      phoneNumber: n.phoneNumber,
      country: n.country,
      status: n.status,
      registrantName: null,
      monthlyCents: n.monthlyCents,
      profileId: n.profileId ? { _id: n.profileId } : null,
      socialAccountId: n.whatsAppAccountId ?? undefined,
      provisionedAt: n.provisionedAt,
      createdAt: n.createdAt,
    })),
    connected: whatsappAccounts
      .filter((a) => a.status === 'connected' && !provisionedAccountIds.has(a.id))
      .map((a) => ({
        accountId: a.id,
        // Per gli account WhatsApp `username` e il numero in formato internazionale.
        phoneNumber: a.username || null,
        displayName: a.displayName,
        profileId: a.profileId,
        connectedAt: a.createdAt,
      })),
    sandbox:
      sandbox && sandbox.accountId
        ? { accountId: sandbox.accountId, phoneNumber: sandbox.phoneNumber, template: sandbox.template?.name }
        : null,
  }
}
