import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { MainLayout } from '@/components/layout/MainLayout';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';
import {
  currentAccountingMonth,
  monthPeriod,
  validPeriod,
  type AccountingPeriod,
  exportFiscalXmls,
  fiscalXmlId,
  fiscalXmlSelectable,
  FiscalExportError,
  FISCAL_XML_STATUSES,
  FISCAL_XML_TYPES,
  listFiscalXmls,
  type FiscalXmlFilter,
} from '@/lib/accounting-xml';

const PAGE_SIZE = 50;
const authorizationDate = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' });

function FiscalXmlList({
  period,
  annual,
  filter,
  onExportingChange,
}: {
  period: AccountingPeriod;
  annual: boolean;
  filter: FiscalXmlFilter;
  onExportingChange: (exporting: boolean) => void;
}) {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ['accounting-xml', user?.id, period, filter],
    queryFn: ({ signal }) => listFiscalXmls(period, filter, signal),
    enabled: Boolean(user),
    staleTime: 0,
  });
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [selectAll, setSelectAll] = useState(annual);
  const [page, setPage] = useState(0);
  const [includeFocus, setIncludeFocus] = useState(false);
  const [failures, setFailures] = useState<string[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const busy = progress !== null;
  const documents = query.data ?? [];
  const pageCount = Math.max(1, Math.ceil(documents.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = documents.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const available = visible.filter(fiscalXmlSelectable).map(fiscalXmlId);
  const downloadable = documents.filter(fiscalXmlSelectable);
  const selected = downloadable.filter((doc) => selectAll !== selection.has(fiscalXmlId(doc)));
  const checkedCount = available.filter((id) => selectAll !== selection.has(id)).length;

  function select(ids: string[], checked: boolean) {
    setSelection((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked !== selectAll) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  async function download() {
    setFailures([]);
    const omitted = annual ? documents.filter((d) => !selected.includes(d)) : [];
    const periodLabel = annual
      ? period.start.slice(0, 4)
      : period.start + '_a_' + period.end + (selected.length < documents.length ? '-selecao' : '');
    const fiscalPending = omitted.map((d) => {
      const description = d.monthUnconfirmed
        ? 'competência por confirmar'
        : fiscalXmlSelectable(d)
          ? 'fora da seleção anual'
          : 'sem caminho e sem chave para consultar na Focus';
      return FISCAL_XML_TYPES[d.kind] + ' ' + d.serie + '/' + d.numero + ': ' + description + '.';
    });
    onExportingChange(true);
    setProgress(0);
    try {
      await exportFiscalXmls(selected, periodLabel, setProgress, {
        arquivosFocus: includeFocus,
        pendenciasDoPeriodo: fiscalPending,
      });
      toast.success('ZIP de XMLs gerado.');
    } catch (error) {
      if (error instanceof FiscalExportError) setFailures(error.pendencias);
      toast.error(error instanceof Error ? error.message : 'Não foi possível gerar o ZIP.');
    } finally {
      setProgress(null);
      onExportingChange(false);
    }
  }

  if (query.isPending) return <p role="status">Carregando documentos fiscais…</p>;
  if (query.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3">
        <p>Não foi possível consultar os documentos fiscais.</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          Tentar novamente
        </Button>
      </div>
    );
  }
  if (documents.length === 0) return <p>Nenhum documento no período selecionado.</p>;

  return (
    <section aria-label="Documentos fiscais" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {busy
            ? `Preparando ZIP: ${progress} de ${selected.length}`
            : `${selected.length} de ${documents.length} selecionados`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={busy || selected.length === downloadable.length}
            onClick={() => {
              setSelectAll(true);
              setSelection(new Set());
            }}
          >
            Selecionar todos os XMLs
          </Button>
          <Button
            variant="outline"
            disabled={!selected.length || busy}
            onClick={() => {
              setSelectAll(false);
              setSelection(new Set());
            }}
          >
            Limpar seleção
          </Button>
          <Button disabled={!selected.length || busy} onClick={() => void download()}>
            <Download className="mr-2 size-4" aria-hidden="true" />
            {busy ? 'Preparando ZIP…' : 'Baixar ZIP'}
          </Button>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id="include-focus"
          checked={includeFocus}
          disabled={busy}
          onCheckedChange={(value) => {
            setIncludeFocus(value === true);
            setFailures([]);
          }}
        />
        <Label htmlFor="include-focus">Incluir PDFs e XMLs de eventos localizados na Focus</Label>
      </div>
      {includeFocus && (
        <p className="text-sm text-muted-foreground">
          O pacote inclui os arquivos localizados. A consulta não confirma que o histórico de
          eventos está completo.
        </p>
      )}
      {annual && selected.length !== documents.length && (
        <p role="status" className="text-sm">
          O ZIP do ano só é gerado com todos os documentos listados, no tipo selecionado. Para
          exportar uma seleção, desmarque «Todos os XMLs do ano».
        </p>
      )}
      {failures.length > 0 && (
        <div role="alert" className="space-y-2 rounded-md border p-3">
          <p className="font-medium">Nenhum ZIP foi gerado. Confira as pendências:</p>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {failures.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-12">
                <Checkbox
                  aria-label="Selecionar XMLs disponíveis nesta página"
                  disabled={busy || !available.length}
                  checked={
                    checkedCount > 0 && (checkedCount === available.length || 'indeterminate')
                  }
                  onCheckedChange={(checked) => select(available, checked === true)}
                />
              </TableHead>
              <TableHead>Tipo</TableHead>
              <TableHead>Série / Número</TableHead>
              <TableHead>Autorização</TableHead>
              <TableHead>Situação fiscal</TableHead>
              <TableHead>Chave de acesso</TableHead>
              <TableHead>XML</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((doc) => {
              const id = fiscalXmlId(doc);
              const type = FISCAL_XML_TYPES[doc.kind];
              return (
                <TableRow key={id}>
                  <TableCell>
                    <Checkbox
                      aria-label={`Selecionar ${type} série ${doc.serie} número ${doc.numero}`}
                      disabled={busy || !fiscalXmlSelectable(doc)}
                      checked={Boolean(fiscalXmlSelectable(doc) && selectAll !== selection.has(id))}
                      onCheckedChange={(checked) => select([id], checked === true)}
                    />
                  </TableCell>
                  <TableCell>{type}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {doc.serie} / {doc.numero}
                  </TableCell>
                  <TableCell>
                    {doc.monthUnconfirmed && 'Competência a conferir'}
                    {doc.data_autorizacao &&
                      authorizationDate.format(new Date(doc.data_autorizacao))}
                  </TableCell>
                  <TableCell>{FISCAL_XML_STATUSES[doc.status]}</TableCell>
                  <TableCell className="font-mono text-xs">{doc.key ?? '—'}</TableCell>
                  <TableCell>
                    {doc.xml_storage_path
                      ? 'Arquivo cadastrado, não verificado'
                      : fiscalXmlSelectable(doc)
                        ? 'Consultar na Focus'
                        : 'Indisponível'}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {pageCount > 1 && (
        <nav
          aria-label="Páginas de documentos"
          className="flex flex-wrap items-center justify-end gap-3"
        >
          <Button
            variant="outline"
            disabled={busy || currentPage === 0}
            onClick={() => setPage(currentPage - 1)}
          >
            Anterior
          </Button>
          <span className="text-sm text-muted-foreground">
            Página {currentPage + 1} de {pageCount}
          </span>
          <Button
            variant="outline"
            disabled={busy || currentPage + 1 === pageCount}
            onClick={() => setPage(currentPage + 1)}
          >
            Próxima
          </Button>
        </nav>
      )}
    </section>
  );
}

export default function AccountingXml() {
  const [custom, setCustom] = useState(() => monthPeriod(currentAccountingMonth()));
  const [annual, setAnnual] = useState(false);
  const [year, setYear] = useState(() => currentAccountingMonth().slice(0, 4));
  const period = annual ? { start: year + '-01-01', end: year + '-12-31' } : custom;
  const [filter, setFilter] = useState<FiscalXmlFilter>('all');
  const [exporting, setExporting] = useState(false);

  return (
    <MainLayout>
      <div className="space-y-6">
        <header>
          <h1 className="text-2xl font-bold tracking-tight">XMLs para contabilidade</h1>
          <p className="text-sm text-muted-foreground">
            Exporte os CT-es e MDF-es emitidos no Hub para a contabilidade. O ZIP inclui os XMLs de
            autorização e o CSV; você pode incluir também os PDFs e eventos disponibilizados pela
            Focus.
          </p>
        </header>
        <div className="flex flex-wrap gap-4">
          <div className="flex items-center gap-2">
            <Checkbox
              id="annual"
              checked={annual}
              disabled={exporting}
              onCheckedChange={(v) => {
                setAnnual(v === true);
                if (v === true) setFilter('all');
              }}
            />
            <Label htmlFor="annual">Todos os XMLs do ano</Label>
          </div>
          {annual ? (
            <div className="space-y-2">
              <Label htmlFor="year">Ano de autorização</Label>
              <Input
                id="year"
                type="number"
                min="2000"
                max="9999"
                value={year}
                disabled={exporting}
                onChange={(e) => setYear(e.target.value)}
              />
            </div>
          ) : (
            (['start', 'end'] as const).map((field) => (
              <div key={field} className="space-y-2">
                <Label htmlFor={field}>{field === 'start' ? 'Data inicial' : 'Data final'}</Label>
                <Input
                  type="date"
                  id={field}
                  value={custom[field]}
                  disabled={exporting}
                  onChange={(e) => setCustom({ ...custom, [field]: e.target.value })}
                />
              </div>
            ))
          )}
          <div className="space-y-2">
            <Label htmlFor="accounting-type">Tipo de documento</Label>
            <Select
              value={filter}
              disabled={exporting}
              onValueChange={(value: FiscalXmlFilter) => setFilter(value)}
            >
              <SelectTrigger id="accounting-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">CT-e e MDF-e</SelectItem>
                <SelectItem value="cte">CT-e</SelectItem>
                <SelectItem value="mdfe">MDF-e</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {validPeriod(period) ? (
          <FiscalXmlList
            key={`${annual}:${period.start}:${period.end}:${filter}`}
            period={period}
            annual={annual}
            filter={filter}
            onExportingChange={setExporting}
          />
        ) : (
          <p>Informe um período válido. A data final deve ser igual ou posterior à inicial.</p>
        )}
      </div>
    </MainLayout>
  );
}
