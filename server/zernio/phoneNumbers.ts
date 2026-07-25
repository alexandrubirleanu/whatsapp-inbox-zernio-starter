// Wrapper per elencare i numeri WhatsApp del tuo account Zernio (per collegarli a una persona).

const ZERNIO_API_BASE_URL = 'https://zernio.com/api'

export type ZernioProvisionedPhoneNumber = {
  _id: string
  phoneNumber: string
  country: string
  status: string
  registrantName: string | null
  monthlyCents: number
  // Oggetto nested ({_id, name}), non uno string id — verificato live su GET /v1/whatsapp/phone-numbers.
  profileId: { _id: string; name?: string } | null
  socialAccountId?: string
  provisionedAt: string
  metaPreverifiedId?: string
  metaVerificationStatus?: string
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

function getApiKey(): string {
  const apiKey = process.env.ZERNIO_API_KEY
  if (!apiKey) {
    throw new Error('[zernio] ZERNIO_API_KEY non impostata')
  }
  return apiKey
}

// GET /v1/whatsapp/phone-numbers: elenca sia i numeri Zernio-provisioned (`numbers`) sia quelli
// collegati via Embedded Signup (`connected`) e l'eventuale sandbox condivisa.
export async function listPhoneNumbers(): Promise<ZernioPhoneNumbersResponse> {
  const response = await fetch(`${ZERNIO_API_BASE_URL}/v1/whatsapp/phone-numbers`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${getApiKey()}`,
      'Content-Type': 'application/json',
    },
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`[zernio] GET /v1/whatsapp/phone-numbers fallita: status ${response.status}, body ${body}`)
  }

  return (await response.json()) as ZernioPhoneNumbersResponse
}
