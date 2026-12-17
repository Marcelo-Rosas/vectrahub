-- Carga compartilhada: libera carreteiro_real < carreteiro_antt (piso) na OS.
-- Caso: lotação negociada com o cliente, mas o caminhão leva cargas de outros
-- remetentes/destinatários; a Vectra paga ao TAC só a sua parte negociada.
-- O cliente continua pagando o valor da cotação (nada muda na cotação).
-- Auditoria: quem/quando vêm de auth.uid()/now() via trigger (não do cliente).

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS carga_compartilhada boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS carga_compartilhada_motivo text,
  ADD COLUMN IF NOT EXISTS carga_compartilhada_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS carga_compartilhada_em timestamptz;

COMMENT ON COLUMN public.orders.carga_compartilhada IS
  'Carga compartilhada (remetentes/destinatários diferentes): permite carreteiro_real abaixo do piso ANTT.';

-- Justificativa obrigatória quando ativa.
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_carga_compartilhada_motivo_chk;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_carga_compartilhada_motivo_chk
  CHECK (
    NOT carga_compartilhada
    OR length(btrim(coalesce(carga_compartilhada_motivo, ''))) >= 10
  );

-- Piso: mantém a regra, exceto carga compartilhada.
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_carreteiro_real_gte_antt;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_carreteiro_real_gte_antt
  CHECK (
    carreteiro_real IS NULL
    OR carreteiro_antt IS NULL
    OR carreteiro_antt <= 0
    OR carreteiro_real >= carreteiro_antt
    OR carga_compartilhada
  );

COMMENT ON CONSTRAINT orders_carreteiro_real_gte_antt ON public.orders IS
  'carreteiro_real negociado >= carreteiro_antt (piso). Sem piso (null/0) ou carga_compartilhada liberado.';

-- Auditoria server-side.
CREATE OR REPLACE FUNCTION public.orders_carga_compartilhada_audit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.carga_compartilhada THEN
      NEW.carga_compartilhada_por := auth.uid();
      NEW.carga_compartilhada_em := now();
    ELSE
      NEW.carga_compartilhada_motivo := NULL;
      NEW.carga_compartilhada_por := NULL;
      NEW.carga_compartilhada_em := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.carga_compartilhada IS DISTINCT FROM OLD.carga_compartilhada
     OR NEW.carga_compartilhada_motivo IS DISTINCT FROM OLD.carga_compartilhada_motivo THEN
    IF NEW.carga_compartilhada THEN
      NEW.carga_compartilhada_por := auth.uid();
      NEW.carga_compartilhada_em := now();
    ELSE
      NEW.carga_compartilhada_motivo := NULL;
      NEW.carga_compartilhada_por := NULL;
      NEW.carga_compartilhada_em := NULL;
    END IF;
  ELSE
    -- Ninguém altera quem/quando sem mudar flag/motivo.
    NEW.carga_compartilhada_por := OLD.carga_compartilhada_por;
    NEW.carga_compartilhada_em := OLD.carga_compartilhada_em;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_carga_compartilhada_audit ON public.orders;
CREATE TRIGGER trg_orders_carga_compartilhada_audit
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.orders_carga_compartilhada_audit();
