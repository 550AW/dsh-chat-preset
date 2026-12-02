// Minimal schemastery stand-in for the 聊天模式 preset bundle.
//
// The bundle lives outside the profile (linked in from a workspace directory), so
// it has no module tree of its own to import the harness's
// `@deepseek-ai/schemastery` from. A local `imports` mapping (`#libs/*` in
// package.json) keeps this import bare and inside the package, so the Loader sees
// it as a declared bundle file.
//
// Only what the app's Loader and Settings UI touch is implemented, with the same
// observable behaviour: a schema is a callable function, a config is validated
// through `schema["~standard"].validate(value)` (Standard Schema), and
// `JSON.stringify(schema)` emits `{ uid, refs }` describing the fields.

/* eslint-disable no-control-regex */

/** Validation failure carrying a readable message and the offending path. */
export class ValidationError extends TypeError {
  name = 'ValidationError'

  /** @param message - what failed. @param options - `{ path }` of the failing value. */
  constructor(message, options = {}) {
    let prefix = '$'
    for (const segment of options.path ?? []) {
      if (typeof segment === 'string') prefix += `.${segment}`
      else if (typeof segment === 'number') prefix += `[${segment}]`
    }
    super(prefix === '$' ? message : `${prefix} ${message}`)
    this.options = options
  }
}

const kSchema = Symbol.for('schemastery.schema')
const isNullable = (value) => value === null || value === undefined
const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Create a schema node. Callable like `schema(value)` to normalize a value.
 * @param options - `{ type, meta?, dict?, list?, inner?, value?, builder? }`.
 */
export function Schema(options = {}) {
  const schema = function normalize(value, resolveOptions) {
    return Schema.resolve(value, schema, resolveOptions)[0]
  }
  Object.assign(schema, options)
  schema.meta ??= {}
  if (typeof schema.callback === 'string') {
    try {
      schema.callback = new Function(`return ${schema.callback}`)()
    } catch {}
  }
  Object.setPrototypeOf(schema, Schema.prototype)
  return schema
}

Schema.prototype = Object.create(Function.prototype)
Schema.prototype[kSchema] = true
Schema.prototype.toString = function toString() {
  if (this.type === 'const') return JSON.stringify(this.value)
  if (this.type === 'object') {
    return `{ ${Object.keys(this.dict).map((key) => `${key}: ${this.dict[key].toString()}`).join(', ')} }`
  }
  if (this.type === 'union' || this.type === 'intersect') {
    return this.list.map((inner) => inner.toString()).join(this.type === 'union' ? ' | ' : ' & ')
  }
  return this.type ?? 'any'
}
Schema.prototype.toJSON = function toJSON() {
  const state = { uid: nextUid(), type: this.type ?? 'any', ...this.meta }
  if (this.type === 'object') {
    state.dict = {}
    for (const key of Object.keys(this.dict)) state.dict[key] = this.dict[key].toJSON()
  } else if (this.type === 'dict') {
    state.inner = this.inner?.toJSON()
  } else if (this.type === 'union' || this.type === 'intersect' || this.type === 'tuple') {
    state.list = this.list.map((inner) => inner.toJSON())
  } else if (this.type === 'array' || this.type === 'lazy') {
    state.inner = this.type === 'lazy' ? this.builder().toJSON() : this.inner.toJSON()
  } else if (this.type === 'const') {
    state.value = this.value
  }
  return state
}

/** Copy a schema with more meta fields; the input schema is left untouched. */
Schema.prototype.metaWith = function metaWith(patch) {
  return Schema({ ...this, meta: { ...this.meta, ...patch } })
}
/** Default value used whenever the field is absent. */
Schema.prototype.default = function withDefault(value) {
  return this.metaWith({ default: value })
}
/** Field documentation shown by the settings UI. */
Schema.prototype.description = function withDescription(text) {
  return this.metaWith({ description: text })
}
/** Lower bound: the number itself, or the length of a string. */
Schema.prototype.min = function withMin(value) {
  return this.metaWith({ min: value })
}
/** Upper bound: the number itself, or the length of a string. */
Schema.prototype.max = function withMax(value) {
  return this.metaWith({ max: value })
}
/** Numbers must be a multiple of `value`, counted from the minimum. */
Schema.prototype.step = function withStep(value) {
  return this.metaWith({ step: value })
}
/** The field must be present. */
Schema.prototype.required = function withRequired() {
  return this.metaWith({ required: true })
}
let uidCounter = 0
const nextUid = () => uidCounter++

Object.defineProperty(Schema.prototype, '~standard', {
  get() {
    return {
      version: 1,
      vendor: 'schemastery',
      validate: (value) => {
        try {
          return { value: Schema.resolve(value, this, {})[0] }
        } catch (error) {
          if (error instanceof ValidationError) return { issues: [{ message: error.message, path: error.options?.path }] }
          throw error
        }
      },
    }
  },
})

/** Resolve one value against one schema node; returns `[value, adapted]`. */
Schema.resolve = function resolve(data, schema, options = {}) {
  if (!schema) return [data]
  if (schema.meta?.volatile) {
    // Volatility only matters to the live loader; the value resolves the same way.
    const plain = Schema({ ...schema, meta: { ...schema.meta, volatile: false } })
    return Schema.resolve(data, plain, options)
  }
  if (isNullable(data) && schema.type !== 'lazy') {
    if (schema.meta?.required) throw new ValidationError('missing required value', options)
    const fallback = schema.meta?.default
    if (!isNullable(fallback)) {
      const clone = typeof fallback === 'object' ? structuredClone(fallback) : fallback
      return Schema.resolve(clone, schema, options)
    }
    // A container schema resolves an absent value as its empty form, so the
    // defaults of its fields still apply. The real schemastery does the same:
    // `object(undefined)` returns the defaulted object, `array(undefined)` [].
    if (schema.type === 'object' || schema.type === 'dict') return resolvers[schema.type]({}, schema, options)
    if (schema.type === 'array' || schema.type === 'tuple') return resolvers[schema.type]([], schema, options)
    return [data]
  }
  const callback = resolvers[schema.type]
  if (!callback) throw new ValidationError(`unsupported type "${schema.type}"`, options)
  return callback(data, schema, options)
}

/**
 * Resolve one property of an object input against the property's schema.
 * @returns the resolved value, `undefined` when absent and optional.
 */
function property(data, key, inner, options) {
  const path = [...(options.path ?? []), key]
  const value = Object.hasOwn(data, key) ? data[key] : undefined
  return Schema.resolve(value, inner, { ...options, path })[0]
}

function checkWithinRange(value, meta, label, options) {
  if (typeof meta.min === 'number' && value < meta.min) throw new ValidationError(`${label} expected >= ${meta.min} but got ${value}`, options)
  if (typeof meta.max === 'number' && value > meta.max) throw new ValidationError(`${label} expected <= ${meta.max} but got ${value}`, options)
}

const resolvers = Object.create(null)
resolvers.string = (data, schema, options) => {
  if (typeof data !== 'string') throw new ValidationError(`expected string but got ${data}`, options)
  checkWithinRange(data.length, schema.meta, 'string length', options)
  return [data]
}
resolvers.number = (data, schema, options) => {
  if (typeof data !== 'number' || Number.isNaN(data)) throw new ValidationError(`expected number but got ${data}`, options)
  checkWithinRange(data, schema.meta, '', options)
  const { step, min = 0 } = schema.meta
  if (typeof step === 'number' && step > 0) {
    const steps = (data - min) / step
    if (Math.abs(steps - Math.round(steps)) > 1e-9) throw new ValidationError(`expected number multiple of ${step} but got ${data}`, options)
  }
  return [data]
}
resolvers.boolean = (data, schema, options) => {
  if (typeof data !== 'boolean') throw new ValidationError(`expected boolean but got ${data}`, options)
  return [data]
}
resolvers.const = (data, schema, options) => {
  if (data !== schema.value) throw new ValidationError(`expected ${JSON.stringify(schema.value)} but got ${JSON.stringify(data)}`, options)
  return [data]
}
resolvers.any = (data) => [data]
resolvers.object = (data, schema, options) => {
  if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options)
  const result = {}
  for (const key of Object.keys(schema.dict ?? {})) {
    const value = property(data, key, schema.dict[key], options)
    if (!isNullable(value) || Object.hasOwn(data, key)) result[key] = value
  }
  // Unknown keys survive resolution, as in schemastery (it merges the input back).
  return [{ ...data, ...result }]
}
resolvers.dict = (data, schema, options) => {
  if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options)
  const result = {}
  for (const key of Object.keys(data)) {
    result[key] = Schema.resolve(data[key], schema.inner, { ...options, path: [...(options.path ?? []), key] })[0]
  }
  return [result]
}
resolvers.array = (data, schema, options) => {
  if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options)
  return [data.map((item, index) => Schema.resolve(item, schema.inner, { ...options, path: [...(options.path ?? []), index] })[0])]
}
resolvers.tuple = (data, schema, options) => {
  if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options)
  const list = schema.list ?? []
  const resolved = list.map((inner, index) => Schema.resolve(data[index], inner, { ...options, path: [...(options.path ?? []), index] })[0])
  return [[...resolved, ...data.slice(resolved.length)]]
}
resolvers.union = (data, schema, options) => {
  for (const inner of schema.list ?? []) {
    try {
      return Schema.resolve(data, inner, options)
    } catch {}
  }
  throw new ValidationError(`expected ${schema.toString()} but got ${JSON.stringify(data)}`, options)
}
resolvers.intersect = (data, schema, options) => {
  let result
  for (const inner of schema.list ?? []) {
    const value = Schema.resolve(data, inner, options)[0]
    if (isNullable(value)) continue
    if (result !== null && typeof result === 'object' && typeof value === 'object') result = { ...result, ...value }
    else if (result === undefined) result = value
  }
  return [result]
}
resolvers.lazy = (data, schema, options) => [Schema.resolve(data, schema.builder(), options)[0]]

/** Accept anything. */
Schema.any = () => new Schema({ type: 'any' })
/** Accept only the given constant. */
Schema.const = (value) => new Schema({ type: 'const', value })
/** A non-negative integer. */
Schema.natural = () => new Schema({ type: 'number', meta: { min: 0 } })
/** A number between 0 and 1. */
Schema.percent = () => new Schema({ type: 'number', meta: { min: 0, max: 1 } })
Schema.string = () => new Schema({ type: 'string' })
Schema.number = () => new Schema({ type: 'number' })
Schema.boolean = () => new Schema({ type: 'boolean' })
Schema.array = (inner) => new Schema({ type: 'array', inner })
Schema.dict = (inner) => new Schema({ type: 'dict', inner })
Schema.tuple = (list) => new Schema({ type: 'tuple', list })
Schema.union = (list) => new Schema({ type: 'union', list })
Schema.intersect = (list) => new Schema({ type: 'intersect', list })
Schema.object = (dict) => new Schema({ type: 'object', dict })
Schema.lazy = (builder) => new Schema({ type: 'lazy', builder })
/** Register a resolver for a custom schema type. */
Schema.extend = (type, resolve) => {
  resolvers[type] = resolve
}
Schema.ValidationError = ValidationError

export default Schema
