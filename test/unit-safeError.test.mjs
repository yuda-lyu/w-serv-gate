import assert from 'assert/strict'
import Boom from '@hapi/boom'
import toSafeError from '../src/_toSafeError.mjs'


//規格第7節: 4xx之例外只交出name、message、code與呼叫位置


let keysOf = (err) => Reflect.ownKeys(err).filter((v) => v !== 'stack' && v !== 'message').sort()


describe('unit-safeError', function() {

    it('name, message, code and the places of the call are kept, the rest is dropped', function() {
        let err = Object.assign(new RangeError('m'), { code: 'ERR_X_1', input: 'secret', data: ['secret'], [Symbol('k')]: 'secret' })
        let r = toSafeError(err)
        assert.deepEqual([r.name, r.message, r.code, keysOf(r)], ['RangeError', 'm', 'ERR_X_1', ['code', 'name']])
        assert.equal(r.stack, err.stack)
        assert.match(r.stack, /^RangeError: m\n {4}at .*unit-safeError/)
        assert.equal(r instanceof Error, true)
        //name與一般錯誤相同: 不列舉, 但opt.funLog可改寫或刪除
        assert.deepEqual({ ...Object.getOwnPropertyDescriptor(r, 'name') }, { value: 'RangeError', enumerable: false, configurable: true, writable: true })
    })

    it('a Boom', function() {
        let r = toSafeError(Boom.badRequest('m', { a: 'secret' }))
        assert.deepEqual([r.name, r.message, r.isBoom, r.output, r.data, keysOf(r)], ['Error', 'm', undefined, undefined, undefined, ['name']])
    })

    it('a stack that does not begin with the present name and message has only the first line', function() {
        let err = new Error('secret')
        assert.match(err.stack, /^Error: secret\n/) //讀取過之stack不隨message改變
        err.message = 'm'
        assert.equal(toSafeError(err).stack, 'Error: m')
        err = new Error('m')
        err.stack = 'Error: m\nsecret\n    at x\n at secret\n'
        assert.equal(toSafeError(err).stack, 'Error: m\n    at x')
    })

    it('a message of more lines is kept whole and is not taken as places', function() {
        let err = new Error('m\n    at n')
        let r = toSafeError(err)
        assert.deepEqual([r.message, r.stack], [err.message, err.stack])
    })

    it('a code or a name of another form is not taken', function() {
        for (let code of ['secret', 'Ab', '1A', 'A b', 'A\nb', '', 5, null, undefined, {}, `A${'B'.repeat(64)}`]) {
            assert.equal('code' in toSafeError(Object.assign(new Error('m'), { code })), false, String(code))
        }
        for (let code of ['E', 'ENOENT', 'ERR_2', `A${'B'.repeat(63)}`]) {
            assert.equal(toSafeError(Object.assign(new Error('m'), { code })).code, code)
        }
        for (let name of ['a b', 'a\nb', '', 5, null, 'a'.repeat(65)]) {
            assert.equal(toSafeError(Object.assign(new Error('m'), { name })).name, 'Error', String(name))
        }
        assert.equal(toSafeError(Object.assign(new Error('m'), { name: 'a'.repeat(64) })).name, 'a'.repeat(64))
    })

    it('an input that is refused gives the fixed text of hapi, with the places of the call', function() {
        let make = (source) => {
            let err = Boom.badRequest('secret')
            err.output.payload.validation = { source, keys: ['secret'] }
            return toSafeError(err)
        }
        for (let source of ['headers', 'params', 'query', 'payload', 'state']) {
            let r = make(source)
            assert.equal(r.message, `Invalid request ${source} input`)
            assert.match(r.stack, new RegExp(`^Error: Invalid request ${source} input\\n {4}at `))
            assert.equal(r.stack.includes('secret'), false)
        }
        assert.equal(make('other').message, 'secret') //不是hapi之驗證錯誤
    })

    it('values that are not errors, and errors that throw when they are read', function() {
        let bad = new Proxy({}, {
            get() {
                throw new Error('secret')
            },
        })
        for (let v of [undefined, null, 'secret', 5, {}, bad]) {
            let r = toSafeError(v)
            assert.deepEqual([r.name, r.message, r.stack, keysOf(r)], ['Error', '', 'Error: ', ['name']])
        }
        assert.equal(toSafeError({ message: 5 }).message, '')
    })

})
