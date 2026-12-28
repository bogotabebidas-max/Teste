-- Esquema do banco (versão 1). Aplicado na inicialização da API.

CREATE TABLE IF NOT EXISTS categorias (
  id        SERIAL PRIMARY KEY,
  nome      TEXT NOT NULL UNIQUE,
  ordem     INT  NOT NULL DEFAULT 0,
  ativa     BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS produtos (
  id             SERIAL PRIMARY KEY,
  codigo_origem  TEXT UNIQUE,              -- id no Delivery VIP / Sphera
  nome           TEXT NOT NULL,
  descricao      TEXT NOT NULL DEFAULT '',
  categoria_id   INT REFERENCES categorias(id),
  preco          NUMERIC(10,2) NOT NULL CHECK (preco >= 0),
  gelada         BOOLEAN NOT NULL DEFAULT FALSE,
  imagem         TEXT NOT NULL DEFAULT '',
  ativo          BOOLEAN NOT NULL DEFAULT TRUE,
  -- Dados fiscais (preenchidos após a auditoria do cadastro do Sphera)
  ean            TEXT,
  ncm            TEXT,
  cest           TEXT,
  cfop           TEXT,
  csosn          TEXT,
  origem         TEXT,
  atualizado_em  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pedidos (
  id            SERIAL PRIMARY KEY,
  numero        INT NOT NULL UNIQUE,
  token         TEXT NOT NULL,             -- para o cliente acompanhar o pedido
  canal         TEXT NOT NULL DEFAULT 'delivery',
  status        TEXT NOT NULL DEFAULT 'novo'
                CHECK (status IN ('novo','preparo','saiu','entregue','cancelado')),
  tipo          TEXT NOT NULL CHECK (tipo IN ('entrega','retirada')),
  cliente_nome  TEXT NOT NULL,
  cliente_fone  TEXT NOT NULL,
  endereco      TEXT NOT NULL DEFAULT '',
  bairro        TEXT NOT NULL DEFAULT '',
  complemento   TEXT NOT NULL DEFAULT '',
  pagamento     TEXT NOT NULL,
  troco         TEXT NOT NULL DEFAULT '',
  obs           TEXT NOT NULL DEFAULT '',
  subtotal      NUMERIC(10,2) NOT NULL,
  taxa_entrega  NUMERIC(10,2) NOT NULL DEFAULT 0,
  total         NUMERIC(10,2) NOT NULL,
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pedidos_criado_em ON pedidos (criado_em DESC);
CREATE INDEX IF NOT EXISTS pedidos_status ON pedidos (status);
CREATE SEQUENCE IF NOT EXISTS pedidos_numero START 1001;

CREATE TABLE IF NOT EXISTS pedido_itens (
  id          SERIAL PRIMARY KEY,
  pedido_id   INT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  produto_id  INT REFERENCES produtos(id),
  nome        TEXT NOT NULL,               -- cópia no momento da venda
  descricao   TEXT NOT NULL DEFAULT '',
  preco       NUMERIC(10,2) NOT NULL,
  qtd         INT NOT NULL CHECK (qtd > 0)
);

CREATE TABLE IF NOT EXISTS pedido_historico (
  id          SERIAL PRIMARY KEY,
  pedido_id   INT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  status      TEXT NOT NULL,
  usuario_id  INT,
  em          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS usuarios (
  id          SERIAL PRIMARY KEY,
  login       TEXT NOT NULL UNIQUE,
  nome        TEXT NOT NULL,
  senha_hash  TEXT NOT NULL,
  papel       TEXT NOT NULL DEFAULT 'operador' CHECK (papel IN ('admin','operador')),
  ativo       BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessoes (
  token       TEXT PRIMARY KEY,
  usuario_id  INT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em   TIMESTAMPTZ NOT NULL
);

-- Integração eGestor (somente leitura nesta etapa)
CREATE TABLE IF NOT EXISTS egestor_produtos (
  codigo           INT PRIMARY KEY,
  dados            JSONB NOT NULL,
  sincronizado_em  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS egestor_grupos_trib (
  codigo     INT PRIMARY KEY,
  descricao  TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS integracao_log (
  id        SERIAL PRIMARY KEY,
  tipo      TEXT NOT NULL,
  inicio    TIMESTAMPTZ NOT NULL DEFAULT now(),
  fim       TIMESTAMPTZ,
  ok        BOOLEAN,
  mensagem  TEXT NOT NULL DEFAULT ''
);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS egestor_codigo INT;

-- Pedidos de orçamento para eventos
CREATE TABLE IF NOT EXISTS orcamentos (
  id             SERIAL PRIMARY KEY,
  numero         INT NOT NULL UNIQUE,
  status         TEXT NOT NULL DEFAULT 'novo'
                 CHECK (status IN ('novo','contato','enviado','fechado','perdido')),
  nome           TEXT NOT NULL,
  telefone       TEXT NOT NULL,
  email          TEXT NOT NULL DEFAULT '',
  tipo_evento    TEXT NOT NULL,
  data_evento    DATE NOT NULL,
  horario        TEXT NOT NULL DEFAULT '',
  local          TEXT NOT NULL,
  convidados     INT NOT NULL CHECK (convidados > 0),
  servicos       TEXT[] NOT NULL DEFAULT '{}',
  detalhes       TEXT NOT NULL DEFAULT '',
  anotacoes      TEXT NOT NULL DEFAULT '',   -- uso interno da loja
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS orcamentos_numero START 101;
CREATE INDEX IF NOT EXISTS orcamentos_status ON orcamentos (status);
ALTER TABLE orcamentos ADD COLUMN IF NOT EXISTS marcas_chopp TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE orcamentos ADD COLUMN IF NOT EXISTS energia TEXT NOT NULL DEFAULT '';

-- Áreas de entrega (taxa por bairro) e configurações gerais da loja
CREATE TABLE IF NOT EXISTS areas_entrega (
  id          SERIAL PRIMARY KEY,
  nome        TEXT NOT NULL UNIQUE,
  taxa        NUMERIC(10,2) NOT NULL CHECK (taxa >= 0),
  tempo_min   INT NOT NULL DEFAULT 30 CHECK (tempo_min > 0),
  ativa       BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS configuracoes (
  chave          TEXT PRIMARY KEY,
  valor          JSONB NOT NULL,
  atualizado_em  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS area_id INT REFERENCES areas_entrega(id) ON DELETE SET NULL;
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS taxa_a_combinar BOOLEAN NOT NULL DEFAULT FALSE;

-- Pix online (pago pelo cliente no checkout)
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS pix_txid TEXT;
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS pix_copia_cola TEXT;
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS pago_em TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS pago_por TEXT NOT NULL DEFAULT '';

-- Endereço: CEP e localização do celular (link do mapa para o entregador)
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS cep TEXT NOT NULL DEFAULT '';
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION;

-- Cadastro completo de produtos: fiscais iguais ao eGestor + campos da loja
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS codigo_proprio TEXT;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS unidade TEXT NOT NULL DEFAULT 'UN';
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS excecao_ipi INT;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS beneficio_fiscal TEXT;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS grupo_tributos INT;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS peso_bruto NUMERIC(10,3);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS peso_liquido NUMERIC(10,3);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS anotacoes_nfe TEXT NOT NULL DEFAULT '';
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS anotacoes_internas TEXT NOT NULL DEFAULT '';
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS preco_custo NUMERIC(10,2);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS preco_promocional NUMERIC(10,2);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS controlar_estoque BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS estoque NUMERIC(12,3);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS estoque_minimo NUMERIC(12,3);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS esgotado BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS qtd_maxima INT;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';

-- Cadastro exportado do Sphera (base do balcão) e revisão das ligações com o site
CREATE TABLE IF NOT EXISTS sphera_produtos (
  codigo       INT PRIMARY KEY,
  nome         TEXT NOT NULL,
  cod_interno  TEXT NOT NULL DEFAULT '',
  ean          TEXT NOT NULL DEFAULT '',
  ncm          TEXT NOT NULL DEFAULT '',
  grupo        TEXT NOT NULL DEFAULT '',
  preco        NUMERIC(10,2),
  estoque      NUMERIC(12,3),
  ativo        BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS sphera_vinculos (
  produto_id    INT PRIMARY KEY REFERENCES produtos(id) ON DELETE CASCADE,
  sugestao      INT,
  nota          INT NOT NULL DEFAULT 0,
  motivo        TEXT NOT NULL DEFAULT '',
  situacao      TEXT NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente', 'confirmado', 'sem_vinculo')),
  escolhido     INT,
  preco_de      TEXT NOT NULL DEFAULT 'site' CHECK (preco_de IN ('site', 'sphera')),
  revisado_por  TEXT NOT NULL DEFAULT '',
  revisado_em   TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS sphera_vinculos_escolhido ON sphera_vinculos (escolhido) WHERE situacao = 'confirmado';
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS sphera_codigo INT;
CREATE UNIQUE INDEX IF NOT EXISTS produtos_sphera_codigo ON produtos (sphera_codigo);
-- O que "Aplicar" gravou em cada produto (para desfazer certinho)
ALTER TABLE sphera_vinculos ADD COLUMN IF NOT EXISTS aplicado JSONB;

-- Perfis tributários: cada um vira um grupo de tributação no eGestor
CREATE TABLE IF NOT EXISTS perfis_tributarios (
  id SERIAL PRIMARY KEY,
  codigo TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  cfop TEXT NOT NULL DEFAULT '',
  csosn TEXT NOT NULL DEFAULT '',
  cst_pis TEXT NOT NULL DEFAULT '',
  cst_cofins TEXT NOT NULL DEFAULT '',
  tem_st BOOLEAN NOT NULL DEFAULT FALSE,
  exige_cest BOOLEAN NOT NULL DEFAULT FALSE,
  mercadoria BOOLEAN NOT NULL DEFAULT TRUE,
  observacao TEXT NOT NULL DEFAULT '',
  fonte TEXT NOT NULL DEFAULT '',
  a_confirmar TEXT NOT NULL DEFAULT '',
  egestor_grupo INT,
  ordem INT NOT NULL DEFAULT 0,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS perfil_id INT REFERENCES perfis_tributarios(id) ON DELETE SET NULL;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS perfil_manual BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS perfil_motivo TEXT NOT NULL DEFAULT '';

-- Histórico das correções de NCM (para auditoria e para desfazer)
CREATE TABLE IF NOT EXISTS ncm_correcoes (
  id SERIAL PRIMARY KEY,
  produto_id INT NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  de TEXT,
  para TEXT NOT NULL,
  por TEXT NOT NULL DEFAULT '',
  em TIMESTAMPTZ NOT NULL DEFAULT now(),
  desfeito BOOLEAN NOT NULL DEFAULT FALSE
);
