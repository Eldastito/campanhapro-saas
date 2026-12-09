/**
 * Votos oficiais do TSE por LOCAL DE VOTAÇÃO — leitura e agregação (sem banco).
 *
 * Fontes (Portal de Dados Abertos do TSE, arquivos CSV dentro de .zip):
 *  - votacao_secao_<ano>_<UF>.csv            → votos por candidato em cada seção
 *  - eleitorado_local_votacao_<ano>.csv      → endereço, bairro e coordenadas de cada local
 *
 * Por que agregar por LOCAL e não guardar seção por seção: uma UF tem centenas de
 * milhares de linhas por seção; por local cai para alguns milhares, com lat/lon
 * de verdade (o mapa não precisa geocodificar nada). O bairro vem do próprio TSE.
 *
 * Formato do TSE: Latin-1, separador `;`, campos entre aspas, "#NULO#"/"-1" para
 * vazio. Os nomes de coluna são conferidos na primeira linha: se o TSE mudar o
 * layout, o import PARA com a lista do que falta — nunca grava dado torto.
 */

export const NULOS = new Set(['', '#NULO#', '#NULO', '#NE#', '#NE', '-1', '-3']);

/** Branco e nulo no TSE (não entram nos votos válidos). */
export const NAO_VALIDOS = new Set(['95', '96', '97']);

export function splitCsvLine(line: string, sep = ';'): string[] {
  const out: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
      } else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === sep) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

export function clean(v: string | undefined): string {
  const s = (v ?? '').trim();
  return NULOS.has(s) ? '' : s;
}

export function normName(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
}

/** Coordenada do TSE: aceita vírgula decimal; -1/0/fora do Brasil vira null. */
export function parseCoord(v: string | undefined, kind: 'lat' | 'lon'): number | null {
  const s = clean(v).replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n === 0) return null;
  if (kind === 'lat' && (n < -34 || n > 6)) return null;
  if (kind === 'lon' && (n < -74.5 || n > -28)) return null;
  return n;
}

export class LayoutError extends Error {}

export function headerIndex(header: string[], required: string[], arquivo: string): Record<string, number> {
  const idx: Record<string, number> = {};
  header.forEach((h, i) => { idx[h.trim().toUpperCase()] = i; });
  const faltando = required.filter((c) => idx[c] === undefined);
  if (faltando.length) {
    throw new LayoutError(`${arquivo}: colunas que não existem no arquivo: ${faltando.join(', ')}. O TSE pode ter mudado o layout — confira o leiame.pdf do zip.`);
  }
  return idx;
}

export const COLS_VOTACAO = ['ANO_ELEICAO', 'NR_TURNO', 'SG_UF', 'SG_UE', 'CD_MUNICIPIO', 'NM_MUNICIPIO', 'NR_ZONA',
  'CD_CARGO', 'DS_CARGO', 'NR_VOTAVEL', 'NM_VOTAVEL', 'QT_VOTOS', 'NR_LOCAL_VOTACAO'] as const;

export const COLS_LOCAIS = ['CD_MUNICIPIO', 'NR_ZONA', 'NR_LOCAL_VOTACAO', 'NM_LOCAL_VOTACAO', 'DS_ENDERECO',
  'NM_BAIRRO', 'NR_LATITUDE', 'NR_LONGITUDE'] as const;

export interface LocalInfo {
  nome: string; endereco: string; bairro: string; lat: number | null; lon: number | null;
}

/** Chave de um local de votação: o número do local só é único dentro de município + zona. */
export const localKey = (cdMun: string, zona: string, local: string) => `${Number(cdMun)}|${Number(zona)}|${Number(local)}`;

/**
 * Locais: várias linhas por local (uma por seção). Fica a coordenada mais
 * frequente do local, para uma seção com coordenada errada não mover o ponto.
 */
export class LocaisAcc {
  private idx: Record<string, number> | null = null;
  private seen = new Map<string, { info: LocalInfo; coords: Map<string, number> }>();

  constructor(private filtroMunicipios?: Set<number>) {}

  push(line: string) {
    const f = splitCsvLine(line);
    if (!this.idx) { this.idx = headerIndex(f, [...COLS_LOCAIS], 'eleitorado_local_votacao'); return; }
    const i = this.idx;
    const cdMun = clean(f[i.CD_MUNICIPIO]);
    if (!cdMun || (this.filtroMunicipios && !this.filtroMunicipios.has(Number(cdMun)))) return;
    const key = localKey(cdMun, clean(f[i.NR_ZONA]), clean(f[i.NR_LOCAL_VOTACAO]));
    let e = this.seen.get(key);
    if (!e) {
      e = { info: { nome: clean(f[i.NM_LOCAL_VOTACAO]), endereco: clean(f[i.DS_ENDERECO]), bairro: clean(f[i.NM_BAIRRO]), lat: null, lon: null }, coords: new Map() };
      this.seen.set(key, e);
    }
    const lat = parseCoord(f[i.NR_LATITUDE], 'lat');
    const lon = parseCoord(f[i.NR_LONGITUDE], 'lon');
    if (lat != null && lon != null) {
      const ck = `${lat}|${lon}`;
      e.coords.set(ck, (e.coords.get(ck) || 0) + 1);
    }
  }

  result(): Map<string, LocalInfo> {
    const out = new Map<string, LocalInfo>();
    for (const [k, e] of this.seen) {
      let best: string | null = null; let n = 0;
      for (const [ck, c] of e.coords) if (c > n) { best = ck; n = c; }
      const [lat, lon] = best ? best.split('|').map(Number) : [null, null];
      out.set(k, { ...e.info, lat, lon });
    }
    return out;
  }
}

export interface VotosLocalRow {
  ano: number; turno: number; cd_cargo: number; ds_cargo: string;
  sg_uf: string; sg_ue: string; cd_municipio: number; nm_municipio: string; nm_municipio_norm: string;
  nr_zona: number; nr_local: number;
  nm_local: string | null; ds_endereco: string | null; nm_bairro: string | null; lat: number | null; lon: number | null;
  votos: Record<string, number>; qt_validos: number; qt_total: number;
}

export interface VotavelRow {
  ano: number; turno: number; cd_cargo: number; ds_cargo: string; sg_uf: string; sg_ue: string;
  nr_votavel: string; nm_votavel: string; qt_votos: number;
}

export interface VotacaoFiltro { cargos?: Set<number>; municipios?: Set<number>; turno?: number }

export class VotacaoAcc {
  private idx: Record<string, number> | null = null;
  private locais = new Map<string, Omit<VotosLocalRow, 'nm_local' | 'ds_endereco' | 'nm_bairro' | 'lat' | 'lon'>>();
  private votaveis = new Map<string, VotavelRow>();
  linhas = 0;

  constructor(private filtro: VotacaoFiltro = {}) {}

  push(line: string) {
    const f = splitCsvLine(line);
    if (!this.idx) { this.idx = headerIndex(f, [...COLS_VOTACAO], 'votacao_secao'); return; }
    const i = this.idx;
    const cdCargo = Number(clean(f[i.CD_CARGO]));
    const cdMun = Number(clean(f[i.CD_MUNICIPIO]));
    const turno = Number(clean(f[i.NR_TURNO]));
    if (this.filtro.cargos && !this.filtro.cargos.has(cdCargo)) return;
    if (this.filtro.municipios && !this.filtro.municipios.has(cdMun)) return;
    if (this.filtro.turno && this.filtro.turno !== turno) return;
    const qt = Number(clean(f[i.QT_VOTOS])) || 0;
    const nr = clean(f[i.NR_VOTAVEL]);
    if (!nr || !qt) return;
    this.linhas++;

    const ano = Number(clean(f[i.ANO_ELEICAO]));
    const zona = clean(f[i.NR_ZONA]);
    const nrLocal = clean(f[i.NR_LOCAL_VOTACAO]);
    const sgUe = clean(f[i.SG_UE]);
    const dsCargo = clean(f[i.DS_CARGO]);
    const sgUf = clean(f[i.SG_UF]);

    const lk = `${ano}|${turno}|${cdCargo}|${localKey(String(cdMun), zona, nrLocal)}`;
    let l = this.locais.get(lk);
    if (!l) {
      const nmMun = clean(f[i.NM_MUNICIPIO]);
      l = { ano, turno, cd_cargo: cdCargo, ds_cargo: dsCargo, sg_uf: sgUf, sg_ue: sgUe, cd_municipio: cdMun,
            nm_municipio: nmMun, nm_municipio_norm: normName(nmMun), nr_zona: Number(zona), nr_local: Number(nrLocal),
            votos: {}, qt_validos: 0, qt_total: 0 };
      this.locais.set(lk, l);
    }
    l.votos[nr] = (l.votos[nr] || 0) + qt;
    l.qt_total += qt;
    if (!NAO_VALIDOS.has(nr)) l.qt_validos += qt;

    const vk = `${ano}|${turno}|${cdCargo}|${sgUe}|${nr}`;
    let v = this.votaveis.get(vk);
    if (!v) {
      v = { ano, turno, cd_cargo: cdCargo, ds_cargo: dsCargo, sg_uf: sgUf, sg_ue: sgUe, nr_votavel: nr, nm_votavel: clean(f[i.NM_VOTAVEL]), qt_votos: 0 };
      this.votaveis.set(vk, v);
    }
    v.qt_votos += qt;
  }

  /** Junta com os locais. Local sem cadastro no arquivo de locais entra sem coordenada (não some voto). */
  result(locais: Map<string, LocalInfo>): { locais: VotosLocalRow[]; votaveis: VotavelRow[]; semCoordenada: number } {
    let semCoordenada = 0;
    const rows: VotosLocalRow[] = [];
    for (const l of this.locais.values()) {
      const info = locais.get(localKey(String(l.cd_municipio), String(l.nr_zona), String(l.nr_local)));
      if (!info || info.lat == null) semCoordenada++;
      rows.push({ ...l, nm_local: info?.nome || null, ds_endereco: info?.endereco || null, nm_bairro: info?.bairro || null,
                  lat: info?.lat ?? null, lon: info?.lon ?? null });
    }
    return { locais: rows, votaveis: Array.from(this.votaveis.values()), semCoordenada };
  }
}

export interface LocalNoMapa {
  lat: number; lon: number; local: string | null; bairro: string | null; endereco: string | null;
  votos: number; validos: number; pct: number | null;
}

export interface BairroResumo { bairro: string; votos: number; validos: number; pct: number | null; locais: number }

/** Resumo por bairro (do próprio TSE) a partir dos locais. Sem válidos → pct null, não zero. */
export function resumoPorBairro(locais: Array<{ bairro: string | null; votos: number; validos: number }>): BairroResumo[] {
  const m = new Map<string, BairroResumo>();
  for (const l of locais) {
    const b = (l.bairro || 'Sem bairro informado').trim();
    const r = m.get(b) || { bairro: b, votos: 0, validos: 0, pct: null, locais: 0 };
    r.votos += l.votos; r.validos += l.validos; r.locais++;
    m.set(b, r);
  }
  return Array.from(m.values())
    .map((r) => ({ ...r, pct: r.validos > 0 ? Math.round((r.votos / r.validos) * 1000) / 10 : null }))
    .sort((a, b) => b.votos - a.votos);
}
