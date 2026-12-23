import isEqual from 'lodash-es/isEqual'
import omit from 'lodash-es/omit'
import pick from 'lodash-es/pick'
import { type MaybeRef, computed, nextTick, unref, watch } from 'vue'
import { type LocationQuery, useRoute, useRouter } from 'vue-router'

export interface UseUrlQuerySyncOptions {
  casts?: Record<string, (value: any) => any>
  serializers?: Record<string, (value: any) => string>
  exclude?: string[]
  preserveOtherQueryParams?: boolean
}

/**
 * Sync between the given state and the URL query params.
 *
 * Caveats:
 * - Does not support objects inside arrays.
 */
export function useUrlQuerySync(
  state: MaybeRef<Record<string, any>>,
  { casts = {}, serializers = {}, exclude = [], preserveOtherQueryParams = false }: UseUrlQuerySyncOptions = {}
): void {
  const route = useRoute()
  const router = useRouter()

  const stateKeys = preserveOtherQueryParams ? Object.keys(unref(state)).filter((key) => !exclude.includes(key)) : null
  const syncedState = computed(() => {
    const values = unref(state)
    return stateKeys ? pick(values, stateKeys) : values
  })

  const routeQuery = computed(() => ({
    path: route.path,
    query: stateKeys ? pick(route.query, stateKeys) : route.query
  }))

  const flattenedDefaultState = flattenObject(syncedState.value)

  let isSyncing = false

  watch(
    routeQuery,
    async (to, from) => {
      if (from && (from.path !== to.path || (stateKeys && isEqual(from.query, to.query)))) {
        return
      }

      if (!isSyncing) {
        isSyncing = true
        await setState()
        isSyncing = false
      }
    },
    { deep: true, immediate: true }
  )

  watch(
    syncedState,
    async () => {
      if (!isSyncing) {
        isSyncing = true
        await setQuery()
        isSyncing = false
      }
    },
    { deep: true }
  )

  async function setState() {
    const newState = unflattenObject({ ...flattenedDefaultState, ...normalizeQuery(routeQuery.value.query) })
    deepAssign(unref(state), newState)

    await nextTick()
    await setQuery()
  }

  async function setQuery() {
    const flattenedState = flattenObject(syncedState.value)
    const newQuery: Record<string, any> = {}

    for (const key in flattenedState) {
      if (!exclude.includes(key) && !isEqual(flattenedState[key], flattenedDefaultState[key])) {
        newQuery[key] = flattenedState[key]
      }
    }

    const currentQuery = normalizeQuery(routeQuery.value.query)

    // Both sides of this comparison hold deserialized values: `newQuery`
    // carries raw state values and `normalizeQuery` runs `casts` on the
    // URL params. Serialization must therefore only happen on the final
    // write below — serializing before the comparison would make a
    // round-tripped value always look different from the state and cause
    // an endless replace loop.
    if (!isEqual(newQuery, currentQuery)) {
      const query = unflattenObject(serializeQuery(newQuery))
      await router.replace(stateKeys
        ? { query: { ...omit(route.query, stateKeys), ...query }, hash: route.hash }
        : { query })
    }
  }

  function serializeQuery(query: Record<string, any>): Record<string, any> {
    const result: Record<string, any> = {}

    for (const key in query) {
      result[key] = serializers[key] ? serializers[key](query[key]) : query[key]
    }

    return result
  }

  function normalizeQuery(query: LocationQuery): Record<string, any> {
    const flattenedQuery = flattenObject(query)
    const result: Record<string, any> = {}

    for (const key in flattenedQuery) {
      if (!exclude.includes(key)) {
        result[key] = casts[key] ? casts[key](flattenedQuery[key]) : flattenedQuery[key]
      }
    }

    return result
  }
}

function flattenObject(obj: Record<string, any>, path: string[] = []): Record<string, any> {
  const result: Record<string, any> = {}

  for (const key in obj) {
    const value = obj[key]

    if (Array.isArray(value)) {
      result[path.concat(key).join('.')] = value.slice()
    } else if (value && typeof value === 'object') {
      Object.assign(result, flattenObject(value, [...path, key]))
    } else {
      result[path.concat(key).join('.')] = value
    }
  }

  return result
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function unflattenObject(obj: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {}

  for (const key in obj) {
    const value = obj[key]
    const keys = key.split('.')

    if (keys.some((k) => UNSAFE_KEYS.has(k))) {
      continue
    }

    let target = result

    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i]
      if (!Object.hasOwn(target, k)) {
        target[k] = {}
      }
      target = target[k]
    }

    target[keys[keys.length - 1]] = value
  }

  return result
}

function deepAssign(target: Record<string, any>, source: Record<string, any>) {
  for (const key in source) {
    if (UNSAFE_KEYS.has(key)) {
      continue
    }

    const value = source[key]

    if (Array.isArray(value)) {
      if (Array.isArray(target[key])) {
        target[key].splice(0, target[key].length, ...value)
      } else {
        target[key] = value
      }
    } else if (value && typeof value === 'object') {
      target[key] = deepAssign(target[key] || {}, value)
    } else {
      target[key] = value
    }
  }

  return target
}
