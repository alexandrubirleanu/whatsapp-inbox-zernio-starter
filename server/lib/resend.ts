type EmailAttachment = {
  filename: string
  // Contenuto del file in base64 (Resend accetta `content` come stringa base64).
  content: string
}

type SendEmailInput = {
  to: string
  subject: string
  html: string
  // Override opzionale del mittente: il dominio deve restare verificato sul tuo account Resend.
  from?: string
  replyTo?: string
  attachments?: EmailAttachment[]
}

// Invio email transazionali via Resend (usato per il magic link di login e le notifiche).
// Config: RESEND_API_KEY + AUTH_SENDER (es. `Nome App <noreply@tuodominio.it>`, dominio verificato
// su Resend). Non logghiamo mai il body: può contenere il magic link (dato sensibile).
export async function sendEmail({ to, subject, html, from, replyTo, attachments }: SendEmailInput): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY
  const fromAddress = from ?? process.env.AUTH_SENDER

  if (!apiKey) {
    throw new Error('[resend] RESEND_API_KEY non impostata')
  }
  if (!fromAddress) {
    throw new Error('[resend] AUTH_SENDER non impostata')
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromAddress,
      to,
      subject,
      html,
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    }),
  })

  if (!response.ok) {
    console.error(`[resend] invio fallito, status ${response.status}`)
    throw new Error(`[resend] invio email fallito con status ${response.status}`)
  }
}
