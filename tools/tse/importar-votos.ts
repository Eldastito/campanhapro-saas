/**
 * Importa os votos oficiais do TSE por local de votação para o Supabase.
 *
 * Roda no computador (ou no servidor), não na aplicação: os arquivos do TSE têm
 * centenas de MB. Lê em fluxo, agrega por local e grava só o resultado.
 *
 * Uso (depois de baixar e DESCOMPACTAR os dois .zip do Portal de Dados Abertos do TSE):
 *
 *   npx tsx tools/tse/importar-votos.ts \
 *     --votacao votacao_secao_2024_RJ.csv \
 *     --locais  eleitorado_local_votacao_2024.csv \
 *     [--cargos 11,13]        (código do cargo no TSE; sem isso, todos)
 *     [--municipios 60011]    (código do município NO TSE; sem isso, a UF inteira)
 *     [--turno 1]
 *     [--simular]             (só mostra o resumo, não grava)
 *
 * Precisa de SUPABASE_URL (ou VITE_SUPABASE_URL) e SUPABASE_SERVICE_ROLE_KEY no .env.
 * Reimportar a mesma eleição substitui os números (upsert pela chave do local).
 */
import * as fs from 'node:fs';
import * as readline from 'node:readline';
import * as dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { LocaisAcc, VotacaoAcc, LayoutError } from '../../src/server/modules/tse/votosLocal';

dotenv.config();

function arg(nome: string): string | undefined {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (nome: string) => process.argv.includes(`--${nome}`);
const numSet = (v?: string) => (v ? new Set(v.split(',').map((x) => Number(x.trim())).filter(Number.isFinite)) : undefined);

async function lerLinhas(caminho: string, push: (l: string) => void) {
  if (!fs.existsSync(caminho)) throw new Error(`Arquivo não encontrado: ${caminho}`);
  const rl = readline.createInterface({ input: fs.createReadStream(caminho, { encoding: 'latin1' }), crlfDelay: Infinity });
  for await (const line of rl) if (line) push(line);
}

async function main() {
  const votacao = arg('votacao');
  const locais = arg('locais');
  if (!votacao || !locais) {
    console.error('Informe --votacao <votacao_secao_ANO_UF.csv> e --locais <eleitorado_local_votacao_ANO.csv>. Veja o topo deste arquivo.');
    process.exit(1);
  }
  const municipios = numSet(arg('municipios'));
  const cargos = numSet(arg('cargos'));
  const turno = arg('turno') ? Number(arg('turno')) : undefined;

  console.log('Lendo locais de votação…');
  const la = new LocaisAcc(municipios);
  await lerLinhas(locais, (l) => la.push(l));
  const mapaLocais = la.result();
  console.log(`  ${mapaLocais.size} locais.`);

  console.log('Lendo votos por seção…');
  const va = new VotacaoAcc({ cargos, municipios, turno });
  await lerLinhas(votacao, (l) => va.push(l));
  const { locais: rows, votaveis, semCoordenada } = va.result(mapaLocais);
  console.log(`  ${va.linhas} linhas com voto → ${rows.length} locais × cargo, ${votaveis.length} candidatos/legendas.`);
  if (semCoordenada) console.log(`  Atenção: ${semCoordenada} locais sem coordenada no arquivo do TSE (ficam fora do mapa, mas entram no resumo por bairro).`);

  if (!rows.length) {
    console.log('Nada para gravar. Confira os filtros (--cargos, --municipios, --turno) e se os arquivos são da mesma eleição.');
    return;
  }
  if (flag('simular')) {
    console.log('Simulação: nada foi gravado. Exemplo de local:', JSON.stringify(rows[0]).slice(0, 400));
    return;
  }

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Faltam SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no .env.');
  const sb = createClient(url, key);

  const gravar = async (tabela: string, dados: any[], conflito: string) => {
    for (let i = 0; i < dados.length; i += 500) {
      const { error } = await sb.from(tabela).upsert(dados.slice(i, i + 500), { onConflict: conflito });
      if (error) throw new Error(`${tabela}: ${error.message}`);
      process.stdout.write(`\r  ${tabela}: ${Math.min(i + 500, dados.length)}/${dados.length}`);
    }
    process.stdout.write('\n');
  };
  await gravar('tse_votos_local', rows, 'ano,turno,cd_cargo,cd_municipio,nr_zona,nr_local');
  await gravar('tse_votaveis', votaveis, 'ano,turno,cd_cargo,sg_ue,nr_votavel');
  console.log('Pronto.');
}

main().catch((e) => {
  console.error(e instanceof LayoutError ? `Layout do TSE diferente do esperado — ${e.message}` : e);
  process.exit(1);
});
