import { Router } from 'express'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../../db/index'
import { teamMembers, templateVariableMappings } from '../../db/schema'
import { requireAuth } from '../../middleware/auth'
import { createTemplate, deleteTemplate, listTemplates, type ZernioTemplateCategory } from '../../zernio/templates'

const TEMPLATE_CATEGORIES: ZernioTemplateCategory[] = ['AUTHENTICATION', 'MARKETING', 'UTILITY']
const VARIABLE_FIELDS = ['name', 'email', 'phone', 'custom'] as const
type VariableField = (typeof VARIABLE_FIELDS)[number]

function isValidField(value: unknown): value is VariableField {
  return typeof value === 'string' && (VARIABLE_FIELDS as readonly string[]).includes(value)
}

type MappingInput = { paramIndex: number; field: VariableField }

function parseMappingsInput(raw: unknown): MappingInput[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null

  const result: MappingInput[] = []

  for (const entry of raw) {
    const paramIndex = Number((entry as Record<string, unknown>)?.paramIndex)
    const field = (entry as Record<string, unknown>)?.field

    if (!Number.isInteger(paramIndex) || paramIndex < 1 || !isValidField(field)) {
      return null
    }

    result.push({ paramIndex, field })
  }

  return result
}

const router = Router()

router.use(requireAuth)

router.get('/', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const teamMember = req.teamMember!

  const [row] = await db.select().from(teamMembers).where(eq(teamMembers.id, teamMember.id))

  if (!row?.zernioProfileId) {
    res.status(409).json({ error: 'zernio_profile_not_configured' })
    return
  }

  try {
    const templates = await listTemplates(row.zernioProfileId)

    if (templates.length === 0) {
      res.json(templates)
      return
    }

    // Le mappature variabili vivono qui (per nome template, univoco su Meta), non su
    // Zernio: un'unica query per tutti i template ritornati invece di una per template.
    const templateNames = templates.map((t) => t.name)
    const mappingRows = await db
      .select()
      .from(templateVariableMappings)
      .where(inArray(templateVariableMappings.templateName, templateNames))

    const mappingsByTemplateName = new Map<string, { paramIndex: number; field: string }[]>()
    for (const row of mappingRows) {
      const list = mappingsByTemplateName.get(row.templateName) ?? []
      list.push({ paramIndex: row.paramIndex, field: row.field })
      mappingsByTemplateName.set(row.templateName, list)
    }

    res.json(
      templates.map((t) => ({
        ...t,
        variableMappings: mappingsByTemplateName.get(t.name) ?? [],
      })),
    )
  } catch (e) {
    res.status(502).json({ error: 'zernio_request_failed', detail: String(e) })
  }
})

router.post('/', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const teamMember = req.teamMember!

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
  const category = typeof req.body?.category === 'string' ? req.body.category : ''
  const language = typeof req.body?.language === 'string' ? req.body.language.trim() : ''
  const bodyText = typeof req.body?.bodyText === 'string' ? req.body.bodyText.trim() : ''
  const mappings = parseMappingsInput(req.body?.variableMappings)

  if (!TEMPLATE_CATEGORIES.includes(category as ZernioTemplateCategory)) {
    res.status(400).json({ error: 'invalid_category' })
    return
  }

  if (!name) {
    res.status(400).json({ error: 'name_required' })
    return
  }

  if (!bodyText) {
    res.status(400).json({ error: 'body_required' })
    return
  }

  if (mappings === null) {
    res.status(400).json({ error: 'invalid_variable_mappings' })
    return
  }

  const [row] = await db.select().from(teamMembers).where(eq(teamMembers.id, teamMember.id))

  if (!row?.zernioProfileId) {
    res.status(409).json({ error: 'zernio_profile_not_configured' })
    return
  }

  try {
    const template = await createTemplate({
      accountId: row.zernioProfileId,
      name,
      category: category as ZernioTemplateCategory,
      language,
      bodyText,
    })

    // Solo le mappature con un campo reale (non "custom", che e il default/no-op) vale
    // la pena salvarle: meno righe, e "nessuna riga" == "tutto testo libero" di default.
    // Template appena creato su Zernio -> nessuna riga preesistente per questo nome,
    // niente da gestire in caso di conflitto (l'eliminazione template pulisce sempre
    // le sue mappature, vedi DELETE sotto).
    const rowsToInsert = mappings.filter((m) => m.field !== 'custom')

    if (rowsToInsert.length > 0) {
      await db
        .insert(templateVariableMappings)
        .values(rowsToInsert.map((m) => ({ templateName: template.name, paramIndex: m.paramIndex, field: m.field })))
    }

    res.status(201).json({ ...template, variableMappings: rowsToInsert })
  } catch (e) {
    res.status(502).json({ error: 'zernio_request_failed', detail: String(e) })
  }
})

router.delete('/:name', async (req, res) => {
  if (!db) {
    res.status(503).json({ error: 'db_unavailable' })
    return
  }

  const teamMember = req.teamMember!
  const name = req.params.name

  const [row] = await db.select().from(teamMembers).where(eq(teamMembers.id, teamMember.id))

  if (!row?.zernioProfileId) {
    res.status(409).json({ error: 'zernio_profile_not_configured' })
    return
  }

  try {
    await deleteTemplate(row.zernioProfileId, name)
    await db.delete(templateVariableMappings).where(eq(templateVariableMappings.templateName, name))
    res.status(200).json({ ok: true })
  } catch (e) {
    res.status(502).json({ error: 'zernio_request_failed', detail: String(e) })
  }
})

export default router
