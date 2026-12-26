import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { linkDir } from '../helpers/link-dir.js'
import { BLOCK_END, BLOCK_START, OutputWriter } from '../../src/safe-write.js'

let root: string
const at = (...p: string[]) => join(root, ...p)
const read = (p: string) => readFile(at(p), 'utf-8')
const open = (dryRun = false) => OutputWriter.open(root, { dryRun })
const legacy = { isLegacy: (s: string) => s.startsWith('LEGACY') }

async function write(path: string, content: string, opts = {}) {
  const w = await open()
  const r = await w.writeFile(at(path), content, opts)
  await w.save()
  return r
}

async function block(content: string, opts = {}) {
  const w = await open()
  const r = await w.writeBlock(at('doc.md'), content, opts)
  await w.save()
  return r
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-sw-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('writeFile', () => {
  it('cria, registra e não regrava o que está igual', async () => {
    expect((await write('a/b.txt', 'x\n')).status).toBe('created')
    const old = new Date('2000-01-01')
    await utimes(at('a/b.txt'), old, old)
    expect((await write('a/b.txt', 'x\n')).status).toBe('unchanged')
    expect((await stat(at('a/b.txt'))).mtimeMs).toBe(old.getTime())
  })

  it('regrava o que ele mesmo gerou, sem backup', async () => {
    await write('a.txt', 'um')
    const r = await write('a.txt', 'dois')
    expect(r).toMatchObject({ status: 'updated', backup: undefined })
  })

  it('faz backup do arquivo gerado e depois editado', async () => {
    await write('a.txt', 'um')
    await writeFile(at('a.txt'), 'editado')
    const r = await write('a.txt', 'dois')
    expect(r.status).toBe('updated')
    expect(await readFile(r.backup!, 'utf-8')).toBe('editado')
    expect(await read('a.txt')).toBe('dois')
  })

  it('não toca em arquivo que não gerou; atualiza o legado com backup', async () => {
    await writeFile(at('a.txt'), 'meu')
    expect((await write('a.txt', 'novo', legacy)).status).toBe('conflict')
    expect(await read('a.txt')).toBe('meu')
    await writeFile(at('a.txt'), 'LEGACY velho')
    const r = await write('a.txt', 'novo', legacy)
    expect(r.status).toBe('updated')
    expect(await readFile(r.backup!, 'utf-8')).toBe('LEGACY velho')
  })

  it('dry-run não grava nada e mostra o mesmo conflito', async () => {
    await writeFile(at('a.txt'), 'meu')
    const w = await open(true)
    expect((await w.writeFile(at('a.txt'), 'novo')).status).toBe('conflict')
    expect((await w.writeFile(at('b.txt'), 'novo')).status).toBe('created')
    await w.save()
    expect(await readdir(root)).toEqual(['a.txt'])
  })

  it('CRLF não conta como edição; binário é copiado intacto', async () => {
    await write('a.txt', 'um\ndois\n')
    await writeFile(at('a.txt'), 'um\r\ndois\r\n')
    expect((await write('a.txt', 'um\ndois\n')).status).toBe('unchanged')
    const bin = Buffer.from([0, 13, 10, 255])
    const w = await open()
    await w.writeFile(at('b.bin'), bin)
    expect(await readFile(at('b.bin'))).toEqual(bin)
  })

  it('manifesto corrompido vira conflito, nunca perda', async () => {
    await write('a.txt', 'um')
    await writeFile(at('.harness/.state/generated.json'), '{nope')
    expect((await write('a.txt', 'dois')).status).toBe('conflict')
    expect(await read('a.txt')).toBe('um')
  })

  it('recusa link para fora da raiz e para dentro de .harness', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'harness-out-'))
    await linkDir(outside, at('out'))
    await mkdir(at('.harness/skills'), { recursive: true })
    await linkDir(at('.harness/skills'), at('inner'))
    expect((await write('out/a.txt', 'x')).status).toBe('conflict')
    expect((await write('inner/a.txt', 'x')).status).toBe('conflict')
    expect(await readdir(outside)).toEqual([])
    expect(await readdir(at('.harness/skills'))).toEqual([])
    await rm(outside, { recursive: true, force: true })
  })
})

describe('removeStale', () => {
  it('apaga só o que gerou e continua igual', async () => {
    await write('m/a/x.txt', 'x')
    await write('m/b.txt', 'b')
    await writeFile(at('m/b.txt'), 'editado')
    await writeFile(at('m/manual.txt'), 'meu')
    const w = await open()
    await w.removeStale(at('m'), new Set())
    await w.save()
    expect((await readdir(at('m'))).sort()).toEqual(['b.txt', 'manual.txt'])
  })
})

describe('writeBlock', () => {
  const full = (inner: string) => `${BLOCK_START}\n${inner}\n${BLOCK_END}\n`

  it('cria o arquivo só com o bloco e é idempotente', async () => {
    expect((await block('g1')).status).toBe('created')
    expect(await read('doc.md')).toBe(full('g1'))
    expect((await block('g1')).status).toBe('unchanged')
  })

  it('acrescenta ao fim de um arquivo manual e troca só o miolo depois', async () => {
    await writeFile(at('doc.md'), '# Meu\r\n\r\ntexto\r\n')
    await block('g1')
    const first = await read('doc.md')
    expect(first.startsWith('# Meu\r\n\r\ntexto\r\n\r\n')).toBe(true)
    expect(first).not.toMatch(/[^\r]\n/)
    await writeFile(at('doc.md'), first + 'depois\r\n')
    const r = await block('g2')
    expect(r.backup).toBeUndefined()
    expect(await read('doc.md')).toBe(first.replace('g1', 'g2') + 'depois\r\n')
  })

  it('miolo editado ganha backup do arquivo inteiro', async () => {
    await block('g1')
    await writeFile(at('doc.md'), full('mexi'))
    const r = await block('g2')
    expect(await readFile(r.backup!, 'utf-8')).toBe(full('mexi'))
  })

  it('marcador sem par ou repetido é conflito', async () => {
    for (const bad of [`${BLOCK_START}\nx\n`, full('a') + full('b'), `${BLOCK_END}\n${BLOCK_START}\n`]) {
      await writeFile(at('doc.md'), bad)
      expect((await block('g')).status).toBe('conflict')
      expect(await read('doc.md')).toBe(bad)
    }
  })

  it('migra o legado: igual à cópia, com acréscimo no fim e editado no meio', async () => {
    const copy = 'LEGACY\nantigo'
    await writeFile(at('doc.md'), copy)
    await block('novo', { ...legacy, legacyCopy: copy })
    expect(await read('doc.md')).toBe(full('novo'))

    await writeFile(at('doc.md'), `${copy}\n\nminhas notas\n`)
    await block('novo', { ...legacy, legacyCopy: copy })
    expect(await read('doc.md')).toBe(`${full('novo')}\nminhas notas\n`)

    await writeFile(at('doc.md'), 'LEGACY\nmexido')
    const r = await block('novo', { ...legacy, legacyCopy: copy })
    expect(await readFile(r.backup!, 'utf-8')).toBe('LEGACY\nmexido')
  })
})
