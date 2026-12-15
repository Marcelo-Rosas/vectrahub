import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import AccountingXml from './AccountingXml';
import type { FiscalXmlDocument } from '@/lib/accounting-xml';

const mocked = vi.hoisted(() => ({
  firstFalse: false,
  documents: [] as FiscalXmlDocument[],
  onDownload: undefined as (() => void) | undefined,
  download: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: <T,>(initial: T | (() => T)) => {
      if (initial === false && !mocked.firstFalse) {
        mocked.firstFalse = true;
        return react.useState(true as T);
      }
      return react.useState(initial);
    },
  };
});
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: mocked.documents, isPending: false, isError: false }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'teste-sintetico' } }) }));
vi.mock('@/components/layout/MainLayout', () => ({
  MainLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/ui/button', () => ({
  Button: ({
    children,
    onClick,
    disabled,
  }: {
    children: ReactNode;
    onClick: () => void;
    disabled: boolean;
  }) => {
    if (Array.isArray(children) && children.includes('Baixar ZIP') && !disabled)
      mocked.onDownload = onClick;
    return <button disabled={disabled}>{children}</button>;
  },
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { storage: { from: () => ({ download: mocked.download }) } },
}));
vi.mock('sonner', () => ({ toast: { success: mocked.success, error: mocked.error } }));

function doc(
  numero: number,
  kind: 'cte' | 'mdfe',
  extra: Partial<FiscalXmlDocument> = {}
): FiscalXmlDocument {
  return {
    numero,
    id: 'teste-' + numero,
    kind,
    ref: 'teste-' + numero,
    key: null,
    serie: 1,
    status: 'authorized',
    data_autorizacao: '2026-06-12T12:00:00Z',
    xml_storage_path: kind + '-documents/' + numero + '.xml',
    ...extra,
  };
}

function renderAnnual() {
  mocked.firstFalse = false;
  mocked.onDownload = undefined;
  mocked.download.mockReset();
  mocked.success.mockClear();
  mocked.error.mockClear();
  mocked.documents = [
    doc(1, 'cte'),
    doc(2, 'mdfe'),
    doc(3, 'cte', { xml_storage_path: null }),
    doc(4, 'cte'),
    doc(5, 'cte', { monthUnconfirmed: true, data_autorizacao: null }),
  ];
  const markup = renderToStaticMarkup(<AccountingXml />);
  expect(markup).toContain('3 de 5 selecionados');
  expect(markup).toContain('Ano de autorização');
  expect(typeof mocked.onDownload).toBe('function');
  return markup;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('lista os arquivos cadastrados como não verificados e agrega as três falhas', async () => {
  const markup = renderAnnual();
  const row4 = markup.match(
    /<tr[^>]*>[^<]*(?:(?!<\/tr>)[\s\S])*?Selecionar CT-e série 1 número 4[\s\S]*?<\/tr>/
  );
  expect(row4?.[0]).toContain('Arquivo cadastrado, não verificado');
  mocked.download.mockImplementation(async (path: string) =>
    path === '4.xml'
      ? { data: null, error: new Error('HTTP 400 de teste') }
      : { data: new Blob(['XML ' + path]), error: null }
  );
  const save = vi.spyOn(URL, 'createObjectURL');
  mocked.onDownload!();
  await vi.waitFor(() =>
    expect(mocked.error).toHaveBeenCalledWith('O ZIP não foi gerado: 3 pendências.')
  );
  expect(mocked.download.mock.calls).toEqual([['1.xml'], ['2.xml'], ['4.xml']]);
  expect(save).not.toHaveBeenCalled();
});

it('mesmo com os três XMLs legíveis, o ZIP anual não é gerado com dois documentos excluídos', async () => {
  const markup = renderAnnual();
  expect(markup).toContain('O ZIP do ano só é gerado com todos os documentos listados');
  mocked.download.mockImplementation(async (path: string) => ({
    data: new Blob(['XML ' + path]),
    error: null,
  }));
  const save = vi.spyOn(URL, 'createObjectURL');
  mocked.onDownload!();
  await vi.waitFor(() =>
    expect(mocked.error).toHaveBeenCalledWith('O ZIP não foi gerado: 2 pendências.')
  );
  expect(save).not.toHaveBeenCalled();
  expect(mocked.download.mock.calls).toEqual([['1.xml'], ['2.xml'], ['4.xml']]);
});
