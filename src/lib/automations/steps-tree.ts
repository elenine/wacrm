import { and, asc, eq, inArray } from 'drizzle-orm'
import { getDb, type Db } from '@/db'
import { automationSteps } from '@/db/schema'

// ------------------------------------------------------------
// Builder payload → flat rows for automation_steps.
// Root steps arrive in order. A Condition step carries its children
// under `branches: { yes: [...], no: [...] }`. We walk the tree and
// assign stable UUIDs so parent_step_id references resolve in a
// single INSERT.
// ------------------------------------------------------------

export interface BuilderStepInput {
  id?: string
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: BuilderStepInput[]; no?: BuilderStepInput[] }
  // Legacy flat form (from template seeds):
  branch?: 'yes' | 'no' | null
  parent_index?: number | null
}

interface InsertRow {
  id: string
  automation_id: string
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  step_type: string
  step_config: Record<string, unknown>
  position: number
}

const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36)

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function replaceSteps(
  automationId: string,
  input: BuilderStepInput[],
  db: Db = getDb(),
): Promise<string | null> {
  try {
    const existing = await db
      .select({ id: automationSteps.id })
      .from(automationSteps)
      .where(eq(automationSteps.automationId, automationId))
    const existingIds = new Set(existing.map((r) => r.id))

    const rows = flattenSteps(automationId, input ?? [])
    const kept = rows.filter((r) => existingIds.has(r.id))
    const added = rows.filter((r) => !existingIds.has(r.id))

    if (added.length > 0) {
      await db.insert(automationSteps).values(
        added.map((r) => ({
          id: r.id,
          automationId: r.automation_id,
          parentStepId: r.parent_step_id,
          branch: r.branch,
          stepType: r.step_type,
          stepConfig: r.step_config,
          position: r.position,
        })),
      )
    }
    for (const r of kept) {
      await db
        .update(automationSteps)
        .set({
          parentStepId: r.parent_step_id,
          branch: r.branch,
          stepType: r.step_type,
          stepConfig: r.step_config,
          position: r.position,
        })
        .where(
          and(
            eq(automationSteps.id, r.id),
            eq(automationSteps.automationId, automationId),
          ),
        )
    }

    const keptIds = new Set(rows.map((r) => r.id))
    const removedIds = [...existingIds].filter((id) => !keptIds.has(id))
    if (removedIds.length > 0) {
      await db
        .delete(automationSteps)
        .where(
          and(
            eq(automationSteps.automationId, automationId),
            inArray(automationSteps.id, removedIds),
          ),
        )
    }
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

export async function insertSteps(
  automationId: string,
  input: BuilderStepInput[],
  db: Db = getDb(),
): Promise<string | null> {
  if (!input || input.length === 0) return null
  const rows = flattenSteps(automationId, input)
  if (rows.length === 0) return null
  try {
    await db.insert(automationSteps).values(
      rows.map((r) => ({
        id: r.id,
        automationId: r.automation_id,
        parentStepId: r.parent_step_id,
        branch: r.branch,
        stepType: r.step_type,
        stepConfig: r.step_config,
        position: r.position,
      })),
    )
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

export function flattenSteps(automationId: string, input: BuilderStepInput[]): InsertRow[] {
  const looksFlat = input.some(
    (s) => s.branch !== undefined || s.parent_index !== undefined,
  )
  const tree = looksFlat ? seedsToTree(input) : input

  const rows: InsertRow[] = []
  const usedIds = new Set<string>()
  function walk(
    steps: BuilderStepInput[],
    parentId: string | null,
    branch: 'yes' | 'no' | null,
  ) {
    steps.forEach((s, idx) => {
      const id =
        s.id && UUID_PATTERN.test(s.id) && !usedIds.has(s.id) ? s.id : uid()
      usedIds.add(id)
      rows.push({
        id,
        automation_id: automationId,
        parent_step_id: parentId,
        branch,
        step_type: s.step_type,
        step_config: s.step_config ?? {},
        position: idx,
      })
      if (s.step_type === 'condition' && s.branches) {
        if (s.branches.yes) walk(s.branches.yes, id, 'yes')
        if (s.branches.no) walk(s.branches.no, id, 'no')
      }
    })
  }
  walk(tree, null, null)
  return rows
}

function seedsToTree(seeds: BuilderStepInput[]): BuilderStepInput[] {
  const nodes: BuilderStepInput[] = seeds.map((s) => ({
    ...s,
    branches: { yes: [], no: [] },
  }))
  const roots: BuilderStepInput[] = []
  nodes.forEach((n, i) => {
    const seed = seeds[i]
    if (seed.parent_index == null) {
      roots.push(n)
    } else {
      const parent = nodes[seed.parent_index]
      parent.branches = parent.branches ?? { yes: [], no: [] }
      const bucket = (seed.branch ?? 'yes') as 'yes' | 'no'
      ;(parent.branches[bucket] ??= []).push(n)
    }
  })
  return roots
}

/**
 * Load the steps for an automation and rebuild the nested tree shape
 * the builder UI expects. One query, O(n) assembly.
 */
export interface BuilderStepNode extends BuilderStepInput {
  id: string
  branches: { yes: BuilderStepNode[]; no: BuilderStepNode[] }
}

interface DbStep {
  id: string
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  step_type: string
  step_config: Record<string, unknown>
  position: number
}

export async function loadStepsTree(
  automationId: string,
  db: Db = getDb(),
): Promise<BuilderStepNode[]> {
  const rows = await db
    .select({
      id: automationSteps.id,
      parent_step_id: automationSteps.parentStepId,
      branch: automationSteps.branch,
      step_type: automationSteps.stepType,
      step_config: automationSteps.stepConfig,
      position: automationSteps.position,
    })
    .from(automationSteps)
    .where(eq(automationSteps.automationId, automationId))
    .orderBy(asc(automationSteps.position)) as DbStep[]

  const byId = new Map<string, BuilderStepNode>()
  for (const row of rows) {
    byId.set(row.id, {
      id: row.id,
      step_type: row.step_type,
      step_config: row.step_config ?? {},
      branches: { yes: [], no: [] },
    })
  }

  const roots: BuilderStepNode[] = []
  for (const row of rows) {
    const node = byId.get(row.id)!
    if (row.parent_step_id) {
      const parent = byId.get(row.parent_step_id)
      if (parent) {
        const bucket = (row.branch ?? 'yes') as 'yes' | 'no'
        parent.branches[bucket].push(node)
      }
    } else {
      roots.push(node)
    }
  }
  return roots
}
