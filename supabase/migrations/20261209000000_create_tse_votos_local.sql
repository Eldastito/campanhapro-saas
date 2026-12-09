-- Votos oficiais do TSE por local de votação (camada "Votos oficiais (TSE)" do Mapa da Campanha).
--
-- Dado PÚBLICO e igual para todas as campanhas: por isso não tem "campaignId".
-- Colunas em snake_case de propósito (exceção ao padrão camelCase do projeto):
-- espelham os nomes do TSE, o que facilita conferir com o leiame.pdf.
-- Quem grava é só o script tools/tse/importar-votos.ts, com a service role.

CREATE TABLE IF NOT EXISTS public.tse_votos_local (
  id                bigserial PRIMARY KEY,
  ano               integer  NOT NULL,
  turno             smallint NOT NULL,
  cd_cargo          integer  NOT NULL,
  ds_cargo          text     NOT NULL,
  sg_uf             text     NOT NULL,
  sg_ue             text     NOT NULL,
  cd_municipio      integer  NOT NULL,   -- código do município NO TSE (não é o do IBGE)
  nm_municipio      text     NOT NULL,
  nm_municipio_norm text     NOT NULL,   -- maiúsculo e sem acento, para filtrar pelo nome
  nr_zona           integer  NOT NULL,
  nr_local          integer  NOT NULL,
  nm_local          text,
  ds_endereco       text,
  nm_bairro         text,
  lat               double precision,
  lon               double precision,
  votos             jsonb    NOT NULL DEFAULT '{}'::jsonb,  -- { "<número do candidato/legenda>": votos }
  qt_validos        integer  NOT NULL DEFAULT 0,             -- sem branco (95), nulo (96) e anulado (97)
  qt_total          integer  NOT NULL DEFAULT 0,
  imported_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ano, turno, cd_cargo, cd_municipio, nr_zona, nr_local)
);
CREATE INDEX IF NOT EXISTS tse_votos_local_busca
  ON public.tse_votos_local (ano, turno, cd_cargo, nm_municipio_norm);

CREATE TABLE IF NOT EXISTS public.tse_votaveis (
  id          bigserial PRIMARY KEY,
  ano         integer  NOT NULL,
  turno       smallint NOT NULL,
  cd_cargo    integer  NOT NULL,
  ds_cargo    text     NOT NULL,
  sg_uf       text     NOT NULL,
  sg_ue       text     NOT NULL,   -- UF (cargos estaduais/federais) ou código do município (municipais)
  nr_votavel  text     NOT NULL,
  nm_votavel  text     NOT NULL,
  qt_votos    integer  NOT NULL DEFAULT 0,
  UNIQUE (ano, turno, cd_cargo, sg_ue, nr_votavel)
);

ALTER TABLE public.tse_votos_local ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tse_votaveis    ENABLE ROW LEVEL SECURITY;

-- Leitura para qualquer usuário logado (dado público do TSE). Sem política de escrita:
-- só a service role grava.
DROP POLICY IF EXISTS tse_votos_local_read ON public.tse_votos_local;
CREATE POLICY tse_votos_local_read ON public.tse_votos_local FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS tse_votaveis_read ON public.tse_votaveis;
CREATE POLICY tse_votaveis_read ON public.tse_votaveis FOR SELECT TO authenticated USING (true);

NOTIFY pgrst, 'reload schema';
