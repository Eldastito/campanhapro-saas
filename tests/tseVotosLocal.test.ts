import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  splitCsvLine, parseCoord, LocaisAcc, VotacaoAcc, LayoutError, resumoPorBairro, normName,
} from '../src/server/modules/tse/votosLocal';
import { createTseVotosRouter } from '../src/server/modules/tse/tseVotosRouter';

// Linhas no formato do TSE (aspas, ";", #NULO#). Dados FICTÍCIOS.
const H_LOC = '"CD_MUNICIPIO";"NR_ZONA";"NR_SECAO";"NR_LOCAL_VOTACAO";"NM_LOCAL_VOTACAO";"DS_ENDERECO";"NM_BAIRRO";"NR_LATITUDE";"NR_LONGITUDE"';
const loc = (mun: number, zona: number, secao: number, local: number, nome: string, bairro: string, lat: string, lon: string) =>
  `"${mun}";"${zona}";"${secao}";"${local}";"${nome}";"RUA X, 1";"${bairro}";"${lat}";"${lon}"`;

const H_VOT = '"ANO_ELEICAO";"NR_TURNO";"SG_UF";"SG_UE";"CD_MUNICIPIO";"NM_MUNICIPIO";"NR_ZONA";"NR_SECAO";"CD_CARGO";"DS_CARGO";"NR_VOTAVEL";"NM_VOTAVEL";"QT_VOTOS";"NR_LOCAL_VOTACAO"';
const vot = (mun: number, zona: number, secao: number, local: number, cargo: number, nr: string, nome: string, qt: number, turno = 1) =>
  `"2024";"${turno}";"RJ";"${mun}";"${mun}";"NITERÓI";"${zona}";"${secao}";"${cargo}";"Vereador";"${nr}";"${nome}";"${qt}";"${local}"`;

describe('leitura do CSV do TSE', () => {
  test('separa campos com aspas e ponto e vírgula dentro', () => {
    assert.deepEqual(splitCsvLine('"a";"b;c";"d ""e"""'), ['a', 'b;c', 'd "e"']);
  });

  test('coordenada com vírgula, vazia, -1 e fora do Brasil', () => {
    assert.equal(parseCoord('-22,9068', 'lat'), -22.9068);
    assert.equal(parseCoord('-1', 'lat'), null);
    assert.equal(parseCoord('#NULO#', 'lon'), null);
    assert.equal(parseCoord('48.85', 'lat'), null);
  });

  test('layout diferente para com a lista do que falta', () => {
    const acc = new VotacaoAcc();
    assert.throws(() => acc.push('"ANO_ELEICAO";"NR_TURNO"'), (e: any) => e instanceof LayoutError && /QT_VOTOS/.test(e.message));
  });

  test('normaliza nome de município', () => {
    assert.equal(normName('  Niterói '), 'NITEROI');
  });
});

describe('agregação por local', () => {
  const montar = () => {
    const la = new LocaisAcc();
    [H_LOC,
      loc(58653, 71, 1, 1015, 'ESCOLA A', 'ICARAÍ', '-22,9', '-43,1'),
      loc(58653, 71, 2, 1015, 'ESCOLA A', 'ICARAÍ', '-22,9', '-43,1'),
      loc(58653, 71, 3, 1015, 'ESCOLA A', 'ICARAÍ', '-23,5', '-43,9'),  // seção com coordenada errada: perde na maioria
      loc(58653, 72, 9, 1015, 'ESCOLA B', 'CENTRO', '-1', '-1'),        // mesmo nº de local em OUTRA zona, sem coordenada
    ].forEach((l) => la.push(l));
    const va = new VotacaoAcc();
    [H_VOT,
      vot(58653, 71, 1, 1015, 13, '12345', 'FULANO', 10),
      vot(58653, 71, 2, 1015, 13, '12345', 'FULANO', 5),
      vot(58653, 71, 1, 1015, 13, '95', 'VOTO BRANCO', 3),
      vot(58653, 71, 1, 1015, 13, '22222', 'BELTRANO', 15),
      vot(58653, 72, 9, 1015, 13, '12345', 'FULANO', 4),
      vot(58653, 71, 1, 1015, 11, '10', 'PREFEITO X', 30),
    ].forEach((l) => va.push(l));
    return va.result(la.result());
  };

  test('soma por local, separa zona e cargo, tira branco dos válidos', () => {
    const { locais } = montar();
    const a = locais.find((l) => l.nr_zona === 71 && l.cd_cargo === 13)!;
    assert.deepEqual(a.votos, { '12345': 15, '95': 3, '22222': 15 });
    assert.equal(a.qt_validos, 30);
    assert.equal(a.qt_total, 33);
    assert.equal(locais.length, 3);
  });

  test('coordenada mais frequente do local; local sem coordenada não perde voto', () => {
    const { locais, semCoordenada } = montar();
    const a = locais.find((l) => l.nr_zona === 71 && l.cd_cargo === 13)!;
    assert.equal(a.lat, -22.9);
    assert.equal(a.nm_bairro, 'ICARAÍ');
    const b = locais.find((l) => l.nr_zona === 72)!;
    assert.equal(b.lat, null);
    assert.equal(b.votos['12345'], 4);
    assert.equal(semCoordenada, 1);
  });

  test('total por candidato', () => {
    const { votaveis } = montar();
    assert.equal(votaveis.find((v) => v.nr_votavel === '12345' && v.cd_cargo === 13)!.qt_votos, 19);
  });

  test('filtro de cargo e turno', () => {
    const va = new VotacaoAcc({ cargos: new Set([11]), turno: 1 });
    [H_VOT, vot(58653, 71, 1, 1015, 13, '12345', 'F', 10), vot(58653, 71, 1, 1015, 11, '10', 'P', 30),
      vot(58653, 71, 1, 1015, 11, '10', 'P', 7, 2)].forEach((l) => va.push(l));
    const { locais } = va.result(new Map());
    assert.equal(locais.length, 1);
    assert.equal(locais[0].votos['10'], 30);
  });
});

describe('resumo por bairro', () => {
  test('sem válidos fica null, não zero', () => {
    const r = resumoPorBairro([{ bairro: 'A', votos: 0, validos: 0 }, { bairro: 'B', votos: 5, validos: 50 }]);
    assert.equal(r[0].bairro, 'B');
    assert.equal(r[0].pct, 10);
    assert.equal(r[1].pct, null);
  });
});

describe('rota /locais', () => {
  const subir = async (fake: any) => {
    const app = express();
    app.use(createTseVotosRouter(fake));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    return { srv, url: `http://127.0.0.1:${port}` };
  };

  test('recusa número que não é só dígitos (vai para dentro do select)', async () => {
    let chamou = false;
    const fake = { from: () => { chamou = true; return {}; } };
    const { srv, url } = await subir(fake);
    try {
      const r = await fetch(`${url}/locais?municipio=Niteroi&ano=2024&turno=1&cargo=13&numero=1,votos`);
      assert.equal(r.status, 400);
      assert.equal(chamou, false);
    } finally { srv.close(); }
  });

  test('devolve locais com coordenada e resumo com todos', async () => {
    let selectUsado = '';
    const rows = [
      { lat: -22.9, lon: -43.1, nm_local: 'ESCOLA A', nm_bairro: 'ICARAÍ', ds_endereco: 'RUA X', qt_validos: 100, v: '20' },
      { lat: null, lon: null, nm_local: 'ESCOLA B', nm_bairro: 'CENTRO', ds_endereco: 'RUA Y', qt_validos: 50, v: null },
    ];
    const q: any = { select: (c: string) => { selectUsado = c; return q; }, eq: () => q, limit: async () => ({ data: rows, error: null }) };
    const { srv, url } = await subir({ from: () => q });
    try {
      const r = await fetch(`${url}/locais?municipio=Niter%C3%B3i&ano=2024&turno=1&cargo=13&numero=12345`);
      const j: any = await r.json();
      assert.equal(r.status, 200);
      assert.match(selectUsado, /v:votos->>12345/);
      assert.equal(j.locais.length, 1);
      assert.equal(j.locais[0].pct, 20);
      assert.equal(j.locaisSemCoordenada, 1);
      assert.equal(j.totalVotos, 20);
      assert.equal(j.totalValidos, 150);
      assert.equal(j.bairros.length, 2);
    } finally { srv.close(); }
  });
});
