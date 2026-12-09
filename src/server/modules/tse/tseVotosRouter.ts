/**
 * Votos oficiais do TSE por local de votação (camada do Mapa da Campanha).
 *
 *   GET /api/v1/tse/eleicoes?municipio=Niterói
 *   GET /api/v1/tse/votaveis?municipio=&ano=&turno=&cargo=
 *   GET /api/v1/tse/locais?municipio=&ano=&turno=&cargo=&numero=
 *
 * Só leitura, sem IA, sem custo. Os dados entram pelo script tools/tse/importar-votos.ts.
 * Município é obrigatório: sem ele a resposta seria a UF inteira (pesado e inútil no mapa).
 */
import { Router, Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normName, resumoPorBairro, type LocalNoMapa } from './votosLocal';

const int = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

export function createTseVotosRouter(supabase: SupabaseClient): Router {
  const router = Router();

  const municipioDe = (req: Request) => normName(String(req.query.municipio || ''));

  router.get('/eleicoes', async (req: Request, res: Response) => {
    const mun = municipioDe(req);
    if (!mun) return res.status(400).json({ error: 'Informe o município.' });
    const { data, error } = await supabase.from('tse_votos_local')
      .select('ano, turno, cd_cargo, ds_cargo').eq('nm_municipio_norm', mun).limit(20000);
    if (error) return res.status(500).json({ error: error.message });
    const m = new Map<string, any>();
    for (const r of data ?? []) m.set(`${r.ano}|${r.turno}|${r.cd_cargo}`, r);
    const eleicoes = Array.from(m.values()).sort((a, b) => b.ano - a.ano || a.turno - b.turno || a.cd_cargo - b.cd_cargo);
    return res.json({ eleicoes });
  });

  router.get('/votaveis', async (req: Request, res: Response) => {
    const mun = municipioDe(req);
    const ano = int(req.query.ano), turno = int(req.query.turno), cargo = int(req.query.cargo);
    if (!mun || !ano || !turno || !cargo) return res.status(400).json({ error: 'Informe município, ano, turno e cargo.' });
    // Descobre a "unidade eleitoral" do cargo naquele município (a UF ou o próprio município).
    const { data: um, error: e1 } = await supabase.from('tse_votos_local')
      .select('sg_ue').eq('nm_municipio_norm', mun).eq('ano', ano).eq('turno', turno).eq('cd_cargo', cargo).limit(1);
    if (e1) return res.status(500).json({ error: e1.message });
    if (!um?.length) return res.json({ votaveis: [] });
    const { data, error } = await supabase.from('tse_votaveis')
      .select('nr_votavel, nm_votavel, qt_votos')
      .eq('ano', ano).eq('turno', turno).eq('cd_cargo', cargo).eq('sg_ue', um[0].sg_ue)
      .order('qt_votos', { ascending: false }).limit(3000);
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ votaveis: data ?? [] });
  });

  router.get('/locais', async (req: Request, res: Response) => {
    const mun = municipioDe(req);
    const ano = int(req.query.ano), turno = int(req.query.turno), cargo = int(req.query.cargo);
    const numero = String(req.query.numero || '');
    // O número vai para dentro do select (votos->>N): só dígitos, para não abrir injeção.
    if (!mun || !ano || !turno || !cargo || !/^\d{1,6}$/.test(numero)) {
      return res.status(400).json({ error: 'Informe município, ano, turno, cargo e o número do candidato.' });
    }
    const { data, error } = await supabase.from('tse_votos_local')
      .select(`lat, lon, nm_local, nm_bairro, ds_endereco, qt_validos, v:votos->>${numero}`)
      .eq('nm_municipio_norm', mun).eq('ano', ano).eq('turno', turno).eq('cd_cargo', cargo)
      .limit(20000);
    if (error) return res.status(500).json({ error: error.message });

    const todos = (data ?? []).map((r: any) => ({
      lat: r.lat, lon: r.lon, local: r.nm_local, bairro: r.nm_bairro, endereco: r.ds_endereco,
      votos: Number(r.v) || 0, validos: Number(r.qt_validos) || 0,
    }));
    const locais: LocalNoMapa[] = todos
      .filter((l) => l.lat != null && l.lon != null)
      .map((l) => ({ ...l, lat: Number(l.lat), lon: Number(l.lon), pct: l.validos > 0 ? Math.round((l.votos / l.validos) * 1000) / 10 : null }));
    const totalVotos = todos.reduce((s, l) => s + l.votos, 0);
    const totalValidos = todos.reduce((s, l) => s + l.validos, 0);
    return res.json({
      locais,
      bairros: resumoPorBairro(todos),
      totalVotos,
      totalValidos,
      pct: totalValidos > 0 ? Math.round((totalVotos / totalValidos) * 1000) / 10 : null,
      locaisSemCoordenada: todos.length - locais.length,
    });
  });

  return router;
}
