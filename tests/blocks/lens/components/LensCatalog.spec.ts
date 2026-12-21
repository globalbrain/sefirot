import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils'
import { FieldRegistry } from 'sefirot/blocks/lens/FieldRegistry'
import LensCatalog from 'sefirot/blocks/lens/components/LensCatalog.vue'
import LensCatalogFooter from 'sefirot/blocks/lens/components/LensCatalogFooter.vue'
import LensSheet from 'sefirot/blocks/lens/components/LensSheet.vue'
import { FieldRegistryKey } from 'sefirot/blocks/lens/composables/FieldRegistry'
import { useLensEdit } from 'sefirot/blocks/lens/composables/LensEdit'
import { TextField } from 'sefirot/blocks/lens/fields/TextField'
import { Http } from 'sefirot/http/Http'
import { setupWithWrapper } from 'tests/Utils'
import { type Ref, computed, defineComponent, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())

const fields = {
  code: { key: 'code', type: 'text', showOnDetail: false },
  title: { key: 'title', type: 'text', showOnDetail: true },
  listOnly: { key: 'listOnly', type: 'text', showOnDetail: false }
}
const filters = [['title', '=', 'Draft']]

type SheetId = string | number | null

function mountCatalog(sheetId: Ref<SheetId> = ref('B'), { urlSync = false, controlled = true, indexField = ref('code') } = {}) {
  const registry = new FieldRegistry()
  registry.register('text', (ctx, data) => new TextField(ctx, data))
  const host = shallowMount(defineComponent({
    components: { LensCatalog },
    setup: () => ({ sheetId, filters, urlSync, indexField }),
    template: `
      <LensCatalog ${controlled ? 'v-model:sheet-id="sheetId"' : ''} :url-sync="urlSync" endpoint="/lens/search" entity="documents"
        :index-field="indexField" :select="['title']" :filters="filters" editable>
        <template #sheet-after="{ id, record, save }">
          <span class="slot-id" :data-type="typeof id">{{ id }}</span>
          <span class="slot-record">{{ record === null ? 'none' : record.title }}</span>
          <button class="save-title" @click="save({ title: 'Edited' })">{{ record?.title }}</button>
        </template>
      </LensCatalog>
    `
  }), {
    global: {
      provide: { [FieldRegistryKey as symbol]: registry },
      stubs: {
        LensCatalog: false, LensSheet: false, SModal: true,
        LensTable: defineComponent({
          props: ['result'],
          setup: () => ({ edit: useLensEdit() }),
          template: '<button v-if="result?.data.length" class="open-row" @click="edit.openSheet(result.data[0])">Open</button>'
        }),
        SSheet: { props: ['open'], template: '<section v-if="open"><slot /></section>' }
      }
    }
  })
  return { catalog: host.getComponent(LensCatalog), sheetId }
}

function mockSearch(query: any) {
  return { query, fields, data: [], pagination: { page: 1, perPage: 100, total: 0 } }
}

function detail(id: string | number, title: string) {
  return { data: { code: { value: id, display: `DOC-${id}` }, title } }
}

describe('LensCatalog linked detail sheet', () => {
  it('follows accepted sheet navigation and keeps the sheet closed when paginating', async () => {
    expectTypeOf<InstanceType<typeof LensCatalog>['$props']>().toHaveProperty('onUpdate:sheetId')
    const { vm: { route, router } } = setupWithWrapper(() => ({ route: useRoute(), router: useRouter() }))
    await router.replace({ query: { q: 'Draft' }, hash: '#pipeline' })
    const model = computed<SheetId>({
      get: () => typeof route.query.opportunity === 'string' ? route.query.opportunity : null,
      set: (id) => {
        const { query, hash } = route
        void router.push({ query: { ...query, opportunity: id === null ? undefined : String(id) }, hash })
      }
    })
    const post = vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) => {
      if (url === '/lens/show') { return detail(input.id, 'Draft') }
      return {
        ...mockSearch(input),
        data: [detail('A', 'Draft').data],
        pagination: { page: input.page, perPage: 100, total: 101 }
      }
    })
    const { catalog } = mountCatalog(model, { urlSync: true })
    await flushPromises()
    const sheet = catalog.getComponent(LensSheet)
    const allowNavigation = ref(false)
    const removeGuard = router.beforeEach(() => allowNavigation.value)
    try {
      await catalog.get('.open-row').trigger('click')
      await flushPromises()
      expect(sheet.props('open')).toBe(false)
      expect(post.mock.calls.some(([url]) => url === '/lens/show')).toBe(false)

      allowNavigation.value = true
      await catalog.get('.open-row').trigger('click')
      await flushPromises()
      expect(sheet.props('open')).toBe(true)
      allowNavigation.value = false
      await catalog.get('button.close').trigger('click')
      await flushPromises()
      expect(sheet.props('open')).toBe(true)

      allowNavigation.value = true
      await catalog.get('button.close').trigger('click')
      await flushPromises()
      expect(sheet.props('open')).toBe(false)
      expect(route.query).toEqual({ q: 'Draft' })
      expect(post.mock.calls.filter(([url]) => url === '/lens/search')).toHaveLength(1)

      catalog.getComponent(LensCatalogFooter).vm.$emit('next')
      await expect.poll(() => route.query.page).toBe('2')
      expect(route.query).toEqual({ q: 'Draft', page: '2' })
      expect(route.hash).toBe('#pipeline')
      expect(sheet.props('open')).toBe(false)

      router.back()
      await flushPromises()
      expect(catalog.get('.slot-id').text()).toBe('A')
      expect(route.hash).toBe('#pipeline')
    } finally {
      removeGuard()
    }
  })

  it.each(['list first', 'detail first'])('shares the visible row with the linked sheet after pagination (%s)', async (order) => {
    const { vm: { router } } = setupWithWrapper(() => ({ router: useRouter() }))
    await router.replace({ query: {} })
    const show = Promise.withResolvers<void>()
    const write = Promise.withResolvers<void>()
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) => {
      if (url === '/lens/search') {
        return { ...mockSearch(input), data: input.page === 2 ? [detail('A', 'Draft').data] : [] }
      }
      if (url === '/lens/show') { await show.promise }
      if (url === '/lens/update') { await write.promise }
      return detail('A', 'Draft')
    })
    const { catalog } = mountCatalog(ref('A'), { urlSync: true })
    await flushPromises()
    if (order === 'detail first') {
      show.resolve()
      await flushPromises()
    }
    await router.push({ query: { page: '2' } })
    await expect.poll(() => catalog.vm.records()[0]?.title).toBe('Draft')
    if (order === 'list first') {
      show.resolve()
      await flushPromises()
    }
    await catalog.get('.save-title').trigger('click')
    try {
      expect(catalog.get('.slot-record').text()).toBe('Edited')
      expect(catalog.vm.records()[0].title).toBe('Edited')
    } finally {
      write.resolve()
      await flushPromises()
    }
  })

  it('opens Create only after the parent clears a linked record', async () => {
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) =>
      url === '/lens/search' ? mockSearch(input) : detail(input.id, 'Draft')
    )
    const selected = ref<SheetId>('B')
    const { catalog } = mountCatalog(computed(() => selected.value))
    await flushPromises()
    const sheet = catalog.getComponent(LensSheet)
    catalog.vm.openCreate()
    await flushPromises()
    expect(catalog.emitted('update:sheetId')).toBeUndefined()
    expect(sheet.props('mode')).toBe('view')

    selected.value = null
    await flushPromises()
    expect(sheet.props('open')).toBe(false)
    catalog.vm.openCreate()
    await flushPromises()
    expect(sheet.props('open')).toBe(true)
    expect(sheet.props('mode')).toBe('create')
  })

  it('uses the new selection when the parent changes the identifier field and selected ID together', async () => {
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) =>
      url === '/lens/search' ? mockSearch(input) : { data: { id: 55, ...detail('B', 'Draft').data } }
    )
    const indexField = ref('code')
    const { catalog, sheetId } = mountCatalog(ref<SheetId>('B'), { indexField })
    await flushPromises()
    indexField.value = 'id'
    sheetId.value = 55
    await flushPromises()
    expect(sheetId.value).toBe(55)
    expect(catalog.get('.slot-id').text()).toBe('55')
    expect(catalog.get('.slot-record').text()).toBe('Draft')

    indexField.value = 'code'
    await flushPromises()
    expect(sheetId.value).toBeNull()
    expect(catalog.getComponent(LensSheet).props('open')).toBe(false)
  })

  it('opens and closes locally when sheet-id is omitted', async () => {
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) =>
      url === '/lens/search' ? { ...mockSearch(input), data: [detail('A', 'Draft').data] } : detail(input.id, 'Draft')
    )
    const { catalog } = mountCatalog(ref(null), { controlled: false })
    await flushPromises()
    await catalog.get('.open-row').trigger('click')
    await flushPromises()
    expect(catalog.get('.slot-id').text()).toBe('A')
    const sheet = catalog.getComponent(LensSheet)
    await catalog.get('button.close').trigger('click')
    expect(sheet.props('open')).toBe(false)

    await catalog.get('.open-row').trigger('click')
    await flushPromises()
    catalog.vm.openCreate()
    await flushPromises()
    expect(sheet.props('mode')).toBe('create')
    await catalog.get('button.close').trigger('click')
    expect(sheet.props('open')).toBe(false)
  })

  it.each([true, false])('exposes the requested ID and only known record data when detail fails (listed: %s)', async (listed) => {
    const show = Promise.withResolvers<never>()
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) =>
      url === '/lens/search' ? { ...mockSearch(input), data: listed ? [detail(1, 'Draft').data] : [] } : show.promise
    )
    const { catalog } = mountCatalog(ref('1'))
    await flushPromises()
    expect(catalog.find('.sheet-loading').exists()).toBe(true)
    expect(catalog.get('.slot-id').text()).toBe('1')
    expect(catalog.get('.slot-record').text()).toBe(listed ? 'Draft' : 'none')
    show.reject(new Error('Cannot load detail'))
    await flushPromises()
    expect(catalog.find('.sheet-error').exists()).toBe(true)
    expect(catalog.get('.slot-id').text()).toBe('1')
    expect(catalog.get('.slot-record').text()).toBe(listed ? 'Draft' : 'none')
  })

  it('loads the saved detail when an edit moves a linked row out of the filter', async () => {
    let title = 'Draft'
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) => {
      if (url === '/lens/search') {
        return { ...mockSearch(input), data: title === 'Draft' ? [detail('B', title).data] : [] }
      }
      if (url === '/lens/update') { title = 'Edited (saved)' }
      return detail(input.id, title)
    })
    const { catalog } = mountCatalog()
    await flushPromises()
    await catalog.get('.save-title').trigger('click')
    await flushPromises()
    await catalog.get('.refresh-banner s-button-stub').trigger('click')
    await flushPromises()
    expect(catalog.vm.records()).toHaveLength(0)
    expect(catalog.get('.save-title').text()).toBe('Edited (saved)')
  })

  it('loads a numeric row only once when the URL reflects its ID as a string', async () => {
    const urlId = ref<string | null>(null)
    const model = computed({ get: () => urlId.value, set: (id: SheetId) => { urlId.value = id === null ? null : String(id) } })
    const post = vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) =>
      url === '/lens/search' ? { ...mockSearch(input), data: [detail(1, 'Draft').data] } : detail(Number(input.id), 'Draft')
    )
    const { catalog } = mountCatalog(model)
    await flushPromises()
    await catalog.get('.open-row').trigger('click')
    await flushPromises()
    expect(urlId.value).toBe('1')
    expect(catalog.get('.slot-id').attributes('data-type')).toBe('string')
    expect(catalog.get('.LensSheet .title').text()).toBe('DOC-1')
    expect(post.mock.calls.filter(([url]) => url === '/lens/show').map(([, input]) => input.id)).toEqual([1])
  })

  it('edits the visible numeric row when opened with its string URL identifier', async () => {
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) => {
      if (url === '/lens/search') { return { ...mockSearch(input), data: [detail(1, 'Draft').data] } }
      if (url === '/lens/update') { throw new Error('Rejected') }
      return detail(Number(input.id), 'Draft')
    })
    const { catalog } = mountCatalog(ref('1'))
    await flushPromises()
    await catalog.get('.save-title').trigger('click')
    await flushPromises()
    expect(catalog.vm.records()[0].title).toBe('Edited')
    await catalog.get('.refresh-banner s-button-stub').trigger('click')
    await flushPromises()
    expect(catalog.get('.save-title').text()).toBe('Draft')
  })

  it.each([
    { onPage: true, readFirst: true },
    { onPage: true, readFirst: false },
    { onPage: false, readFirst: true },
    { onPage: false, readFirst: false }
  ])('preserves an edit across a deep-link read (on page: $onPage, read finishes first: $readFirst)', async ({ onPage, readFirst }) => {
    const write = Promise.withResolvers<void>()
    const staleRead = Promise.withResolvers<void>()
    let delayNextRead = false
    let title = 'Draft'
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) => {
      if (url === '/lens/search') {
        return { ...mockSearch(input), data: onPage ? [detail(1, title).data] : [] }
      }
      if (url === '/lens/update') {
        await write.promise
        title = input.values.title
      }
      const snapshot = detail(1, title)
      if (url === '/lens/show' && delayNextRead) {
        delayNextRead = false
        await staleRead.promise
      }
      return snapshot
    })

    const { catalog, sheetId } = mountCatalog(ref<SheetId>(1))
    await flushPromises()
    await catalog.get('.save-title').trigger('click')
    await catalog.get('button.close').trigger('click')
    delayNextRead = true
    sheetId.value = '1'
    await flushPromises()
    expect(delayNextRead).toBe(false)

    const [first, second] = readFirst ? [staleRead, write] : [write, staleRead]
    first.resolve()
    await flushPromises()
    second.resolve()
    await flushPromises()
    expect(title).toBe('Edited')
    expect(catalog.get('.save-title').text()).toBe('Edited')
    if (onPage) { expect(catalog.vm.records()[0].title).toBe('Edited') }
  })

  it('keeps the requested record open after a pending create finishes', async () => {
    const create = Promise.withResolvers<void>()
    const post = vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) => {
      if (url === '/lens/search') { return mockSearch(input) }
      if (url === '/lens/create') { await create.promise; return detail('new', 'Created') }
      return detail(input.id, 'Draft')
    })
    const { catalog, sheetId } = mountCatalog(ref<SheetId>(null))
    await flushPromises()
    catalog.vm.openCreate()
    await flushPromises()
    await catalog.get('.footer s-button-stub[mode="info"]').trigger('click')
    await flushPromises()
    expect(post).toHaveBeenCalledWith('/lens/create', expect.anything())
    sheetId.value = 'C'
    await flushPromises()
    expect(catalog.getComponent(LensSheet).props('mode')).toBe('create')
    create.resolve()
    await flushPromises()
    expect(sheetId.value).toBe('C')
    expect(catalog.get('.LensSheet .title').text()).toBe('DOC-C')
  })

  it('opens and switches records without changing the list, and clears the model on close', async () => {
    const post = vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) =>
      url === '/lens/search' ? mockSearch(input) : detail(input.id, 'Draft')
    )
    const { catalog, sheetId } = mountCatalog()
    await flushPromises()

    expect(catalog.get('.LensSheet .title').text()).toBe('DOC-B')
    expect(post).toHaveBeenCalledWith('/lens/show', expect.objectContaining({ id: 'B', select: ['code', 'title'] }))
    sheetId.value = 'C'
    await flushPromises()
    expect(catalog.get('.LensSheet .title').text()).toBe('DOC-C')
    expect(post.mock.calls.filter(([url]) => url === '/lens/search')).toEqual([
      ['/lens/search', expect.objectContaining({ filters, page: 1 })]
    ])
    await catalog.vm.refresh()
    expect(catalog.getComponent(LensSheet).props('open')).toBe(true)
    await catalog.get('button.close').trigger('click')
    expect(sheetId.value).toBeNull()
  })

  it.each([true, false])('shows the saved value after an off-page edit (write accepted: %s)', async (accepted) => {
    let title = 'Draft'
    vi.spyOn(Http.prototype, 'post').mockImplementation(async (url, input) => {
      if (url === '/lens/search') { return mockSearch(input) }
      if (url === '/lens/update') {
        if (!accepted) { throw new Error('Update refused') }
        title = 'Edited (saved)'
      }
      return detail(input.id, title)
    })
    const { catalog } = mountCatalog()
    await flushPromises()
    await catalog.get('button.save-title').trigger('click')
    await flushPromises()
    expect(catalog.get('button.save-title').text()).toBe(accepted ? 'Edited (saved)' : 'Draft')
    expect(Http.prototype.post).toHaveBeenCalledWith('/lens/update', expect.objectContaining({ id: 'B', values: { title: 'Edited' } }))
  })
})
