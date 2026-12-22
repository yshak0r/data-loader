import React, { useState, useEffect, useCallback, useRef } from 'react';
import { TitleBar } from '@/components/layout/TitleBar';
import { NavigationSidebar, NavTab } from '@/components/layout/NavigationSidebar';
import { DashboardView } from '@/components/views/DashboardView';
import { ImportAndGridView } from '@/components/views/ImportAndGridView';
import { OrderGroupingView } from '@/components/views/OrderGroupingView';
import { ExecutionView } from '@/components/views/ExecutionView';
import { DocumentationView } from '@/components/views/DocumentationView';
import { SqlScriptsView } from '@/components/views/SqlScriptsView';
import { ConnectionDialog } from '@/components/modals/ConnectionDialog';
import { CleanDatabaseDialog } from '@/components/modals/CleanDatabaseDialog';
import { ClearStagedDataDialog } from '@/components/modals/ClearStagedDataDialog';
import { ApplyPromotionsDialog } from '@/components/modals/ApplyPromotionsDialog';
import { InventoryAdjustmentDialog } from '@/components/modals/InventoryAdjustmentDialog';
import { RossConnectSettingsDialog } from '@/components/modals/RossConnectSettingsDialog';
import { CustomTableDialog } from '@/components/modals/CustomTableDialog';
import { ActivationModal } from '@/components/modals/ActivationModal';
import { OperatorLoginModal } from '@/components/modals/OperatorLoginModal';
import {
  GridCounts,
  DatabaseConfig,
  LoaderDomain,
  ColumnDefinition,
  StagingTableInfo,
  DomainExecutionState,
  ExecutionLogEntry,
  SqlScriptSlot,
  SqlScriptInfo,
  RossConnectConfig,
  ApplyPromotionsRequest,
  ApplyPromotionsResult,
  InventoryAdjustmentRequest,
  InventoryAdjustmentResult,
} from '@/types/dcloader';
import { loadRossConnectConfig, saveRossConnectConfig, isRossConnectConfigured } from '@/lib/rossConnectClient';
import { LicenseStatus } from '@/types/security';
import { dbClient } from '@/lib/dbClient';
import { EventsOn, EventsOff } from '@/../wailsjs/runtime/runtime';

export const App: React.FC = () => {
  const [currentTab, setCurrentTab] = useState<NavTab>('dashboard');
  const [fileName, setFileName] = useState<string>('');
  const [domain, setDomain] = useState<LoaderDomain>('inventory');
  const [activeCustomTable, setActiveCustomTable] = useState<string | null>(null);

  // SQL Server Grid & Table State — holds either DC or SO rows depending on domain
  const [gridRows, setGridRows] = useState<any[]>([]);
  const [totalRows, setTotalRows] = useState<number>(0);
  const [columns, setColumns] = useState<ColumnDefinition[]>([]);
  const [columnFilters, setColumnFilters] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<GridCounts>({
    total: 0,
    valid: 0,
    error: 0,
    loaded: 0,
    failed: 0,
  });

  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [lastStagedInfo, setLastStagedInfo] = useState<string | null>(null);

  const createDefaultExecutionState = (): DomainExecutionState => ({
    isRunning: false,
    progress: 0,
    activeStep: 0,
    executionMode: 'dryrun',
    logs: [],
    isCompleted: false,
    ruleBreakdown: [],
    lastLoaderResult: null,
  });

  const [executionStates, setExecutionStates] = useState<Record<LoaderDomain, DomainExecutionState>>({
    inventory: createDefaultExecutionState(),
    sales_orders: createDefaultExecutionState(),
  });
  const runningExecRef = useRef<Record<LoaderDomain, boolean>>({
    inventory: false,
    sales_orders: false,
  });

  // Database Connection Profile State - Disconnected by default until confirmed
  const [isDbConfigOpen, setIsDbConfigOpen] = useState(false);
  const [isCleanDialogOpen, setIsCleanDialogOpen] = useState(false);
  const [isClearStagedDialogOpen, setIsClearStagedDialogOpen] = useState(false);
  const [rossConnectConfig, setRossConnectConfig] = useState<RossConnectConfig>(() => loadRossConnectConfig());
  const [isApplyPromotionsOpen, setIsApplyPromotionsOpen] = useState(false);
  const [isInventoryAdjustmentOpen, setIsInventoryAdjustmentOpen] = useState(false);
  const [isRossConnectSettingsOpen, setIsRossConnectSettingsOpen] = useState(false);
  const [lastPromotionSummary, setLastPromotionSummary] = useState<string>('');
  const [lastInventoryAdjustmentSummary, setLastInventoryAdjustmentSummary] = useState<string>('');
  const [isCustomTableDialogOpen, setIsCustomTableDialogOpen] = useState(false);
  const [isActivationOpen, setIsActivationOpen] = useState(false);
  const [isOperatorLoginOpen, setIsOperatorLoginOpen] = useState(false);
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus>({
    isActivated: false,
    machineId: '',
  });
  const [dbConnected, setDbConnected] = useState(false);
  const [dbConfig, setDbConfig] = useState<DatabaseConfig>(() => {
    try {
      const stored = localStorage.getItem('dc_loader_last_active_config');
      if (stored) {
        return JSON.parse(stored);
      }
    } catch (_) {}
    return {
      profileName: 'Primary SQL Server',
      host: 'localhost',
      port: 1433,
      database: 'fin_demo',
      user: 'fin_demo',
      password: '',
      companyCode: 'CORP',
      authType: 'sql',
      encrypt: false,
      trustServerCertificate: true,
      division: '1',
    };
  });

  // Query staging table directly from SQL Server (domain-aware or custom table)
  const refreshGridData = useCallback(async (
    page = currentPage,
    size = pageSize,
    filter = statusFilter,
    search = searchQuery,
    targetDomain = domain,
    activeColFilters = columnFilters,
    targetTable = activeCustomTable
  ) => {
    setIsLoading(true);
    try {
      const res = await dbClient.queryGrid({
        page,
        pageSize: size,
        statusFilter: filter,
        search,
        domain: targetTable ? undefined : targetDomain,
        targetTable: targetTable || undefined,
        columnFilters: activeColFilters,
      });
      setDbConnected(res.connected);
      setGridRows(res.rows || []);
      setTotalRows(res.total || 0);
      setCounts(res.counts || { total: 0, valid: 0, error: 0, loaded: 0, failed: 0 });
      setColumns(res.columns || []);
    } catch (err) {
      console.warn('Grid query notice:', err);
      // Verify actual connectivity so a staging table or grid query issue does not falsely mark DB as offline
      try {
        const s = await dbClient.getStatus();
        setDbConnected(s.connected);
      } catch (_) {
        setDbConnected(false);
      }
    } finally {
      setIsLoading(false);
    }
  }, [currentPage, pageSize, statusFilter, searchQuery, domain, columnFilters, activeCustomTable]);

  const handleColumnFilterChange = useCallback((columnName: string, value: string | null) => {
    setColumnFilters((prev) => {
      const updated = { ...prev };
      if (value === null || value === undefined || value.trim() === '') {
        delete updated[columnName];
      } else {
        updated[columnName] = value.trim();
      }
      setCurrentPage(1);
      refreshGridData(1, pageSize, statusFilter, searchQuery, domain, updated, activeCustomTable);
      return updated;
    });
  }, [pageSize, statusFilter, searchQuery, domain, activeCustomTable, refreshGridData]);

  const handleClearAllColumnFilters = useCallback(() => {
    setColumnFilters({});
    setCurrentPage(1);
    refreshGridData(1, pageSize, statusFilter, searchQuery, domain, {}, activeCustomTable);
  }, [pageSize, statusFilter, searchQuery, domain, activeCustomTable, refreshGridData]);

  const handleDomainChange = useCallback((newDomain: LoaderDomain) => {
    setActiveCustomTable(null);
    setDomain(newDomain);
    setCurrentPage(1);
    setStatusFilter('ALL');
    setSearchQuery('');
    setColumnFilters({});
    setFileName('');
    setLastStagedInfo(null);
    if (dbConnected) {
      refreshGridData(1, pageSize, 'ALL', '', newDomain, {}, null);
    } else {
      setGridRows([]);
      setTotalRows(0);
      setColumns([]);
      setCounts({ total: 0, valid: 0, error: 0, loaded: 0, failed: 0 });
    }
  }, [dbConnected, pageSize, refreshGridData]);

  const handleCustomTableSelect = useCallback((table: StagingTableInfo) => {
    setActiveCustomTable(table.fullName);
    setCurrentPage(1);
    setStatusFilter('ALL');
    setSearchQuery('');
    setColumnFilters({});
    setFileName('');
    setLastStagedInfo(null);
    if (dbConnected) {
      refreshGridData(1, pageSize, 'ALL', '', domain, {}, table.fullName);
    } else {
      setGridRows([]);
      setTotalRows(0);
      setColumns([]);
      setCounts({ total: 0, valid: 0, error: 0, loaded: 0, failed: 0 });
    }
  }, [dbConnected, pageSize, domain, refreshGridData]);

  // Check hardware licensing status on initial launch
  useEffect(() => {
    const checkLicense = async () => {
      try {
        const status = await dbClient.getLicenseStatus();
        setLicenseStatus(status);
        if (!status.isActivated) {
          setIsActivationOpen(true);
        } else if (status.requiresAuth && !status.isAuthenticated) {
          setIsOperatorLoginOpen(true);
        }
      } catch (err) {
        console.error('Error checking license status:', err);
      }
    };
    checkLicense();
  }, []);

  // Restore any previously uploaded custom scripts to backend manager on mount
  useEffect(() => {
    try {
      const domains: LoaderDomain[] = ['inventory', 'sales_orders'];
      for (const d of domains) {
        const stored = JSON.parse(localStorage.getItem(`custom_sql_scripts_${d}`) || '{}');
        for (const slot of Object.keys(stored)) {
          if (stored[slot]) {
            dbClient.setSqlScript(slot as any, stored[slot], d);
          }
        }
      }
      // Also check legacy custom_sql_scripts key for backward compatibility
      const legacy = JSON.parse(localStorage.getItem('custom_sql_scripts') || '{}');
      for (const slot of Object.keys(legacy)) {
        if (legacy[slot]) {
          dbClient.setSqlScript(slot as any, legacy[slot], 'inventory');
        }
      }
    } catch (_) {}
  }, []);

  // Auto-connect to the last active database configuration on application launch
  useEffect(() => {
    const autoConnect = async () => {
      try {
        const stored = localStorage.getItem('dc_loader_last_active_config');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed && parsed.host && parsed.database) {
            const res = await dbClient.connect(parsed);
            if (res.success) {
              setDbConnected(true);
              await refreshGridData();
            }
          }
        }
      } catch (err) {
        console.warn('Auto-connection on startup skipped or failed:', err);
      }
    };
    autoConnect();
  }, []);

  // Listen to Wails streaming upload progress event
  useEffect(() => {
    const cancelProgress = EventsOn('dcload:uploadProgress', (p: { loaded: number }) => {
      if (p && typeof p.loaded === 'number') {
        setUploadProgress(p.loaded);
      }
    });

    return () => {
      if (cancelProgress) {
        cancelProgress();
      } else {
        EventsOff('dcload:uploadProgress');
      }
    };
  }, []);

  // Poll live staging counts while an execution is running so Dashboard, ExecutionView,
  // and sidebar stats update in real time regardless of page navigation.
  const isActiveDomainRunning = executionStates[domain]?.isRunning;
  useEffect(() => {
    if (!dbConnected || !isActiveDomainRunning || activeCustomTable) {
      return;
    }

    let cancelled = false;
    const pollCounts = async () => {
      const liveCounts = await dbClient.getStagingCounts(domain);
      if (!cancelled && liveCounts) {
        setCounts(liveCounts);
      }
    };

    pollCounts();
    const timer = window.setInterval(pollCounts, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [dbConnected, isActiveDomainRunning, domain, activeCustomTable]);

  // Listen for counts-updated events emitted by Go after dry run / loader execution.
  // This ensures all count stats (sidebar, dashboard, ribbons) refresh immediately
  // regardless of which view is currently active, without requiring a user action.
  useEffect(() => {
    const cancelCounts = EventsOn('dcload:countsUpdated', () => {
      // Re-fetch counts from SQL Server in-place (preserves current page/filter/search)
      refreshGridData(currentPage, pageSize, statusFilter, searchQuery, domain, columnFilters, activeCustomTable);
    });

    return () => {
      if (cancelCounts) {
        cancelCounts();
      } else {
        EventsOff('dcload:countsUpdated');
      }
    };
  }, [currentPage, pageSize, statusFilter, searchQuery, domain, columnFilters, activeCustomTable, refreshGridData]);

  // Open native file dialog and stream CSV directly into the active staging table
  const handleOpenFilePicker = async () => {
    if (!dbConnected) {
      setIsDbConfigOpen(true);
      return;
    }

    const res = await dbClient.openFileDialog('Select CSV File', '*.csv;*.CSV;*.txt;*.dat', 'CSV Files (*.csv;*.txt)');
    if (!res.canceled && res.filePath && res.fileName) {
      setFileName(res.fileName);
      setIsUploading(true);
      setUploadProgress(0);
      setLastStagedInfo(null);

      if (activeCustomTable) {
        const uploadRes = await dbClient.uploadCsvToTable(
          res.filePath,
          dbConfig.companyCode,
          dbConfig.division || '1',
          activeCustomTable
        );
        setIsUploading(false);

        if (uploadRes.success) {
          setLastStagedInfo(
            `Staged ${uploadRes.totalRows.toLocaleString()} rows into SQL Server [${dbConfig.database}].${activeCustomTable} at ${dbConfig.host}`
          );
          setCurrentPage(1);
          setStatusFilter('ALL');
          await refreshGridData(1, pageSize, 'ALL', searchQuery, domain, columnFilters, activeCustomTable);
          setCurrentTab('importer');
        } else {
          alert(`CSV Bulk Insert to SQL Server failed: ${uploadRes.error}`);
        }
        return;
      }

      const uploadRes = await dbClient.uploadCsv(res.filePath, dbConfig.companyCode, domain, dbConfig.division);
      setIsUploading(false);

      if (uploadRes.success) {
        // Auto-switch domain if the CSV was detected as a different type
        const detectedDomain = (uploadRes as any).domain as LoaderDomain | undefined;
        if (detectedDomain && detectedDomain !== domain) {
          setDomain(detectedDomain);
        }
        const activeDomain = detectedDomain ?? domain;
        const tableName = activeDomain === 'sales_orders' ? '[FIN].[KAS_SO_LOADS]' : '[FIN].[KAS_DC_LOADS]';
        setLastStagedInfo(
          `Staged ${uploadRes.totalRows.toLocaleString()} rows into SQL Server [${dbConfig.database}].${tableName} at ${dbConfig.host}`
        );
        setCurrentPage(1);
        setStatusFilter('ALL');
        await refreshGridData(1, pageSize, 'ALL', searchQuery, activeDomain, columnFilters, null);
        setCurrentTab('importer');
      } else {
        alert(`CSV Bulk Insert to SQL Server failed: ${uploadRes.error}`);
      }
    }
  };

  // Run dry run validation SQL script against the active staging table
  const handleRunDryRun = async () => {
    await handleRunExecution(domain, 'dryrun');
  };

  // Run live loader SQL script against the active staging table
  const handleExecuteLoader = async () => {
    await handleRunExecution(domain, 'loader');
  };

  const updateExecutionState = useCallback(
    (targetDomain: LoaderDomain, updater: (prev: DomainExecutionState) => DomainExecutionState) => {
      setExecutionStates((prev) => ({
        ...prev,
        [targetDomain]: updater(prev[targetDomain]),
      }));
    },
    []
  );

  const addExecutionLog = useCallback(
    (targetDomain: LoaderDomain, level: ExecutionLogEntry['level'], message: string) => {
      const entry: ExecutionLogEntry = {
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toLocaleTimeString(),
        level,
        message,
      };
      updateExecutionState(targetDomain, (prev) => ({
        ...prev,
        logs: [...prev.logs, entry],
      }));
    },
    [updateExecutionState]
  );

  const handlePromotionsStart = useCallback(
    (req: ApplyPromotionsRequest) => {
      const range = (a: string, b: string) => (a || b ? `${a || '*'}..${b || '*'}` : 'all');
      addExecutionLog(
        'sales_orders',
        'info',
        `[Promotions] ${req.simulate ? 'Simulate' : 'LIVE apply'} started - company ${req.companyCode}, program ${range(
          req.programFrom,
          req.programTo
        )}, promotion ${range(req.promotionFrom, req.promotionTo)}`
      );
    },
    [addExecutionLog]
  );

  const handlePromotionsComplete = useCallback(
    (res: ApplyPromotionsResult) => {
      const level: ExecutionLogEntry['level'] =
        res.outcome === 'info' ? 'success' : res.outcome === 'warn' ? 'warn' : 'error';
      res.promotions.forEach((p) => {
        addExecutionLog(
          'sales_orders',
          p.linesFailed > 0 || ['FAILED', 'NOT_ACTIVE', 'SKIPPED'].includes(p.applyStatus) ? 'warn' : 'info',
          `[Promotions] ${p.programId}/${p.promotionCode} ${p.applyStatus} - qualified ${p.linesQualified}, applied ${p.linesApplied}, failed ${p.linesFailed}${p.applyStatusDesc ? ` (${p.applyStatusDesc})` : ''}`
        );
      });
      addExecutionLog('sales_orders', level, `[Promotions] ${res.message} (${(res.durationMs / 1000).toFixed(1)} s)`);
      const when = new Date().toLocaleTimeString();
      setLastPromotionSummary(
        `${res.simulate ? 'Simulate' : 'Live'} at ${when} - ${res.outcome.toUpperCase()}, ${res.summary.total} promotion(s), ${res.summary.linesQualified} line(s) qualified, ${res.summary.linesApplied} applied`
      );
    },
    [addExecutionLog]
  );

  const handleInventoryAdjustmentStart = useCallback(
    (req: InventoryAdjustmentRequest) => {
      addExecutionLog(
        'inventory',
        'info',
        `[Inventory V2] ${req.direction} started - company ${req.control.companyCode}, movement ${req.control.movementCode}, ${req.lines.length} line(s)`
      );
    },
    [addExecutionLog]
  );

  const handleInventoryAdjustmentComplete = useCallback(
    (res: InventoryAdjustmentResult) => {
      const level: ExecutionLogEntry['level'] =
        res.outcome === 'info' ? 'success' : res.outcome === 'warn' ? 'warn' : 'error';
      addExecutionLog('inventory', level, `[Inventory V2] ${res.message} (${(res.durationMs / 1000).toFixed(1)} s)`);
      const when = new Date().toLocaleTimeString();
      setLastInventoryAdjustmentSummary(`${res.direction} at ${when} - ${res.outcome.toUpperCase()}: ${res.message}`);
    },
    [addExecutionLog]
  );

  const handleSetExecutionMode = useCallback(
    (targetDomain: LoaderDomain, mode: 'dryrun' | 'loader') => {
      updateExecutionState(targetDomain, (prev) =>
        prev.isRunning ? prev : { ...prev, executionMode: mode }
      );
    },
    [updateExecutionState]
  );

  const handleClearExecutionLogs = useCallback(
    (targetDomain: LoaderDomain) => {
      updateExecutionState(targetDomain, (prev) => ({
        ...prev,
        logs: [],
      }));
    },
    [updateExecutionState]
  );

  const handleRunExecution = useCallback(
    async (
      targetDomain: LoaderDomain,
      mode: 'dryrun' | 'loader',
      passedScripts?: Record<SqlScriptSlot, SqlScriptInfo> | null
    ) => {
      if (!dbConnected) {
        addExecutionLog(targetDomain, 'error', 'SQL Server connection required. Please connect to SQL Server first.');
        setIsDbConfigOpen(true);
        return;
      }

      if (runningExecRef.current[targetDomain]) {
        addExecutionLog(targetDomain, 'warn', 'An execution is already running in the background for this domain.');
        return;
      }

      const targetTableName = targetDomain === 'sales_orders' ? '[FIN].[KAS_SO_LOADS]' : '[FIN].[KAS_DC_LOADS]';
      if (counts.total === 0) {
        addExecutionLog(
          targetDomain,
          'warn',
          `No records found in ${targetTableName}. Please upload a CSV file to stage records first.`
        );
        return;
      }

      runningExecRef.current[targetDomain] = true;
      updateExecutionState(targetDomain, (prev) => ({
        ...prev,
        executionMode: mode,
        isRunning: true,
        isCompleted: false,
        progress: 10,
        activeStep: 1,
      }));

      let scriptsMap = passedScripts;
      if (!scriptsMap) {
        try {
          scriptsMap = await dbClient.getAllSqlScripts(targetDomain);
        } catch (_) {
          scriptsMap = null;
        }
      }

      if (mode === 'dryrun') {
        const currentScript = scriptsMap?.dry_run;
        const isLoaded = Boolean(currentScript && currentScript.content && currentScript.content.trim().length > 0);
        if (!isLoaded) {
          addExecutionLog(
            targetDomain,
            'error',
            'No Dry Run Validation script loaded. Please configure a script in SQL Scripts Config.'
          );
          updateExecutionState(targetDomain, (prev) => ({ ...prev, isRunning: false }));
          runningExecRef.current[targetDomain] = false;
          return;
        }
        const scriptLabel = `[${currentScript!.currentFileName || currentScript!.defaultFileName}] (${
          currentScript!.isCustom ? 'Custom Uploaded' : 'Default Script'
        })`;

        addExecutionLog(targetDomain, 'info', '=== Launching SQL Dry Run Validation Batch ===');
        addExecutionLog(
          targetDomain,
          'info',
          `Server: ${dbConfig.host} | Database: ${dbConfig.database} | Staging Table: ${targetTableName}`
        );
        addExecutionLog(targetDomain, 'info', `Executing SQL Script: ${scriptLabel}`);

        updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 35, activeStep: 2 }));

        try {
          const res = await dbClient.executeDryRun(targetDomain);
          updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 70, activeStep: 3 }));

          if (res.success) {
            addExecutionLog(targetDomain, 'success', 'SQL script batch executed successfully.');
            addExecutionLog(
              targetDomain,
              'info',
              `Summary: Total ${res.counts.total} | Verified: ${res.counts.valid} | Errors: ${res.counts.errors}`
            );

            if (res.ruleBreakdown && res.ruleBreakdown.length > 0) {
              updateExecutionState(targetDomain, (prev) => ({
                ...prev,
                ruleBreakdown: res.ruleBreakdown || [],
              }));
              addExecutionLog(targetDomain, 'info', '--- Validation Rules Breakdown ---');
              res.ruleBreakdown.forEach((rb) => {
                if (rb.errorCount > 0) {
                  addExecutionLog(targetDomain, 'warn', `  • ${rb.ruleName}: ${rb.errorCount} row(s) failed`);
                } else {
                  addExecutionLog(targetDomain, 'info', `  • ${rb.ruleName}: Passed (0 errors)`);
                }
              });
            }

            updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 90, activeStep: 4 }));
            await refreshGridData(currentPage, pageSize, statusFilter, searchQuery, targetDomain);

            updateExecutionState(targetDomain, (prev) => ({
              ...prev,
              progress: 100,
              activeStep: 5,
              isCompleted: true,
            }));
            setLastStagedInfo(
              `Dry Run Completed: ${res.counts.valid} valid, ${res.counts.errors} errors in ${targetTableName}`
            );
            addExecutionLog(targetDomain, 'success', `Grid state refreshed directly from SQL Server ${targetTableName}.`);
          } else {
            addExecutionLog(targetDomain, 'error', `Execution failed: ${res.message}`);
            updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 100 }));
          }
        } catch (err: any) {
          addExecutionLog(targetDomain, 'error', `Database execution error: ${err.message}`);
          updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 100 }));
        } finally {
          updateExecutionState(targetDomain, (prev) => ({ ...prev, isRunning: false }));
          runningExecRef.current[targetDomain] = false;
        }
      } else {
        const currentScript = scriptsMap?.loader;
        const isLoaded = Boolean(currentScript && currentScript.content && currentScript.content.trim().length > 0);
        if (!isLoaded) {
          addExecutionLog(
            targetDomain,
            'error',
            'No Loader script loaded. Please configure a script in SQL Scripts Config.'
          );
          updateExecutionState(targetDomain, (prev) => ({ ...prev, isRunning: false }));
          runningExecRef.current[targetDomain] = false;
          return;
        }
        const scriptLabel = `[${currentScript!.currentFileName || currentScript!.defaultFileName}] (${
          currentScript!.isCustom ? 'Custom Uploaded' : 'Default Script'
        })`;

        addExecutionLog(targetDomain, 'info', '=== Launching Live Loader SQL Batch Execution ===');
        addExecutionLog(targetDomain, 'info', `Target: ${dbConfig.host} / [${dbConfig.database}].${targetTableName}`);
        addExecutionLog(
          targetDomain,
          'info',
          `Executing SQL Script: ${scriptLabel} on records with STATUS_FLAG = 'V'...`
        );

        updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 35, activeStep: 2 }));

        try {
          const res = await dbClient.executeLoader(targetDomain);
          updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 70, activeStep: 3 }));

          if (res.success) {
            if (res.loaded > 0) {
              addExecutionLog(targetDomain, 'success', `Transaction committed! Batch ID: [${res.batchId}].`);
              addExecutionLog(
                targetDomain,
                'success',
                `${res.loaded} record${res.loaded === 1 ? '' : 's'} successfully loaded into Ross ERP.`
              );
            } else if (
              res.message &&
              (res.message.toLowerCase().includes('no verified') || res.message.toLowerCase().includes('no records'))
            ) {
              addExecutionLog(targetDomain, 'warn', `Loader skipped: ${res.message}`);
              addExecutionLog(
                targetDomain,
                'warn',
                `Ensure Dry Run validation has been run first and there are records with STATUS_FLAG = 'V'.`
              );
            } else {
              addExecutionLog(targetDomain, 'warn', `Loader completed. Backend: ${res.message}`);
              addExecutionLog(
                targetDomain,
                'info',
                `Check the grid for STATUS_FLAG = 'P' or 'L' rows to confirm the ERP commit.`
              );
            }
            if (res.failed > 0) {
              addExecutionLog(
                targetDomain,
                'warn',
                `${res.failed} record${res.failed === 1 ? '' : 's'} failed to load — stamped as STATUS_FLAG = 'F'. Check the grid for details.`
              );
            }

            updateExecutionState(targetDomain, (prev) => ({
              ...prev,
              lastLoaderResult: { loaded: res.loaded, failed: res.failed ?? 0, batchId: res.batchId },
              progress: 90,
              activeStep: 4,
            }));
            await refreshGridData(currentPage, pageSize, statusFilter, searchQuery, targetDomain);

            updateExecutionState(targetDomain, (prev) => ({
              ...prev,
              progress: 100,
              activeStep: 5,
              isCompleted: true,
            }));
            setLastStagedInfo(
              res.failed > 0
                ? `Batch Committed: ${res.loaded} records loaded into Ross ERP, ${res.failed} failed/uncommitted (Batch ${res.batchId})`
                : `Batch Committed: ${res.loaded} records loaded into Ross ERP (Batch ${res.batchId})`
            );
            addExecutionLog(targetDomain, 'info', `Reloaded updated records from SQL Server ${targetTableName}.`);
          } else {
            addExecutionLog(targetDomain, 'error', `Loader script error: ${res.message}`);
            updateExecutionState(targetDomain, (prev) => ({
              ...prev,
              lastLoaderResult: { loaded: 0, failed: res.failed ?? 0, batchId: res.batchId },
            }));
            await refreshGridData(currentPage, pageSize, statusFilter, searchQuery, targetDomain);
            updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 100 }));
          }
        } catch (err: any) {
          addExecutionLog(targetDomain, 'error', `Loader error: ${err.message}`);
          await refreshGridData(currentPage, pageSize, statusFilter, searchQuery, targetDomain);
          updateExecutionState(targetDomain, (prev) => ({ ...prev, progress: 100 }));
        } finally {
          updateExecutionState(targetDomain, (prev) => ({ ...prev, isRunning: false }));
          runningExecRef.current[targetDomain] = false;
        }
      }
    },
    [
      dbConnected,
      counts.total,
      dbConfig.host,
      dbConfig.database,
      currentPage,
      pageSize,
      statusFilter,
      searchQuery,
      refreshGridData,
      updateExecutionState,
      addExecutionLog,
    ]
  );

  // Load sample dataset into the active staging table
  const handleLoadSampleCsv = async (type: 'valid' | 'errors') => {
    if (!dbConnected) {
      setIsDbConfigOpen(true);
      return;
    }

    let defaultName: string;
    let refPath: string;

    if (domain === 'sales_orders') {
      defaultName = 'order_from_csv_sample.csv';
      refPath = `reference/Fw__sample_files_for_upload_inventory_and_so/${defaultName}`;
    } else {
      defaultName = type === 'valid' ? 'dcload_test.csv' : 'dcload_test_errors.csv';
      refPath = `reference/New_81/${defaultName}`;
    }

    setFileName(defaultName);
    setIsLoading(true);

    try {
      const uploadRes = await dbClient.uploadCsv(refPath, dbConfig.companyCode, domain, dbConfig.division);
      const tableName = domain === 'sales_orders' ? '[FIN].[KAS_SO_LOADS]' : '[FIN].[KAS_DC_LOADS]';
      if (uploadRes.success) {
        setLastStagedInfo(
          `Staged test suite (${defaultName}): ${uploadRes.totalRows} rows in ${tableName}`
        );
        setCurrentPage(1);
        setStatusFilter('ALL');
        await refreshGridData(1, pageSize, 'ALL', '');
        setCurrentTab('importer');
      } else {
        alert(`Failed to load dataset: ${uploadRes.error}`);
      }
    } catch (err: any) {
      console.error('Error loading sample dataset:', err);
      alert(`Error loading sample dataset: ${err.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  // Clear staged records from the active staging table
  const handleClearStagedComplete = async (deletedRows: number) => {
    const tableName = activeCustomTable
      || (domain === 'sales_orders' ? '[FIN].[KAS_SO_LOADS]' : '[FIN].[KAS_DC_LOADS]');
    setFileName('');
    setLastStagedInfo(
      `Staged data cleared — ${deletedRows.toLocaleString()} row(s) removed from [${dbConfig.database}].${tableName}`
    );
    setCurrentPage(1);
    await refreshGridData(1, pageSize, statusFilter, searchQuery);
  };

  // Export filtered CSV from the active staging table
  const handleExportData = async (filter: 'all' | 'valid' | 'error' | 'loaded') => {
    if (!dbConnected) {
      setIsDbConfigOpen(true);
      return;
    }

    const csvContent = await dbClient.exportData(filter, domain);
    const suffix = filter === 'valid' ? '_VALID' : filter === 'error' ? '_ERRORS' : '_ALL';
    const prefix = domain === 'sales_orders' ? 'soload' : 'dcload';
    const defaultName = (fileName ? fileName.replace('.csv', '') : prefix) + `${suffix}.CSV`;

    await dbClient.saveFileDialog(defaultName, csvContent);
  };

  // Handle sidebar navigation
  const handleSelectNavTab = (tab: NavTab) => {
    if (tab === 'errors') {
      setStatusFilter('E');
      setCurrentPage(1);
      refreshGridData(1, pageSize, 'E', searchQuery);
      setCurrentTab('importer');
    } else {
      setCurrentTab(tab);
    }
  };

  // Handle database disconnect
  const handleDisconnect = async () => {
    try {
      await dbClient.disconnect();
      setDbConnected(false);
      setLastStagedInfo('Database connection disconnected.');
    } catch (err: any) {
      console.error('Failed to disconnect database:', err);
    }
  };

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-background text-foreground select-none">
      {/* Frameless Modern Titlebar */}
      <TitleBar
        domain={domain}
        activeCustomTable={activeCustomTable}
        division={dbConfig.division || '1'}
        onDomainChange={handleDomainChange}
        onSelectCustomTable={handleCustomTableSelect}
        onOpenCustomTableDialog={() => setIsCustomTableDialogOpen(true)}
        companyCode={dbConfig.companyCode}
        dbConnected={dbConnected}
        dbHost={dbConfig.host}
        dbDatabase={dbConfig.database}
        onOpenDbConfig={() => setIsDbConfigOpen(true)}
        onOpenCleanDialog={() => setIsCleanDialogOpen(true)}
        onOpenClearStagedDialog={() => setIsClearStagedDialogOpen(true)}
        onDisconnect={handleDisconnect}
        licenseStatus={licenseStatus}
        onOpenLicenseDialog={() => setIsActivationOpen(true)}
        onLockSession={async () => {
          const fresh = await dbClient.lockOperatorSession();
          setLicenseStatus(fresh);
          setIsOperatorLoginOpen(true);
        }}
      />

      {/* Main App Body */}
      <div className="flex flex-1 overflow-hidden">
        {/* Navigation Sidebar */}
        <NavigationSidebar
          domain={domain}
          currentTab={currentTab}
          onSelectTab={handleSelectNavTab}
          errorCount={counts.error}
          totalRows={counts.total}
          dbConnected={dbConnected}
          dbHost={dbConfig.host}
          onOpenDbConfig={() => setIsDbConfigOpen(true)}
          onDisconnect={handleDisconnect}
        />

        {/* View Port Container */}
        <main className="flex-1 overflow-hidden bg-background">
          {currentTab === 'dashboard' && (
            <DashboardView
              domain={domain}
              counts={counts}
              fileName={fileName}
              dbConnected={dbConnected}
              dbHost={dbConfig.host}
              dbDatabase={dbConfig.database}
              executionState={executionStates[domain]}
              onNavigateTab={(tab, filter) => {
                if (filter) {
                  setStatusFilter(filter);
                  refreshGridData(1, pageSize, filter, searchQuery);
                }
                setCurrentTab(tab);
              }}
              onOpenFilePicker={handleOpenFilePicker}
              onRunDryRun={handleRunDryRun}
              onExecuteLoader={handleExecuteLoader}
              onLoadSampleCsv={handleLoadSampleCsv}
              onOpenDbConfig={() => setIsDbConfigOpen(true)}
              onOpenCleanDialog={() => setIsCleanDialogOpen(true)}
              onOpenClearStagedDialog={() => setIsClearStagedDialogOpen(true)}
              onOpenApplyPromotions={() => setIsApplyPromotionsOpen(true)}
              onOpenInventoryAdjustment={() => setIsInventoryAdjustmentOpen(true)}
              onOpenRossConnectSettings={() => setIsRossConnectSettingsOpen(true)}
              rossConnectConfigured={isRossConnectConfigured(rossConnectConfig)}
              lastPromotionSummary={lastPromotionSummary}
              lastInventoryAdjustmentSummary={lastInventoryAdjustmentSummary}
            />
          )}

          {currentTab === 'importer' && (
            <ImportAndGridView
              domain={domain}
              activeTargetTable={activeCustomTable}
              rows={gridRows}
              columns={columns}
              totalRows={totalRows}
              counts={counts}
              fileName={fileName}
              currentPage={currentPage}
              pageSize={pageSize}
              statusFilter={statusFilter}
              searchQuery={searchQuery}
              isLoading={isLoading}
              isUploading={isUploading}
              uploadProgress={uploadProgress}
              dbConnected={dbConnected}
              dbHost={dbConfig.host}
              dbDatabase={dbConfig.database}
              lastStagedInfo={lastStagedInfo}
              onPageChange={(p) => {
                setCurrentPage(p);
                refreshGridData(p, pageSize, statusFilter, searchQuery);
              }}
              onPageSizeChange={(s) => {
                setPageSize(s);
                setCurrentPage(1);
                refreshGridData(1, s, statusFilter, searchQuery);
              }}
              onStatusFilterChange={(f) => {
                setStatusFilter(f);
                setCurrentPage(1);
                refreshGridData(1, pageSize, f, searchQuery);
              }}
              onSearchChange={(q) => {
                setSearchQuery(q);
                setCurrentPage(1);
                refreshGridData(1, pageSize, statusFilter, q);
              }}
              columnFilters={columnFilters}
              onColumnFilterChange={handleColumnFilterChange}
              onClearAllColumnFilters={handleClearAllColumnFilters}
              onOpenFilePicker={handleOpenFilePicker}
              onRunDryRun={handleRunDryRun}
              onRefresh={() => refreshGridData()}
              onExportValid={() => handleExportData('valid')}
              onExportErrors={() => handleExportData('error')}
              onExportAll={() => handleExportData('all')}
              onOpenDbConfig={() => setIsDbConfigOpen(true)}
              onOpenClearStagedDialog={() => setIsClearStagedDialogOpen(true)}
            />
          )}

          {currentTab === 'lpns' && domain === 'sales_orders' && (
            <OrderGroupingView
              rows={gridRows}
              totalRows={totalRows}
              isLoading={isLoading}
              onRefresh={() => refreshGridData()}
            />
          )}

          {currentTab === 'execution' && (
            <ExecutionView
              domain={domain}
              counts={counts}
              fileName={fileName}
              companyCode={dbConfig.companyCode}
              dbConnected={dbConnected}
              dbHost={dbConfig.host}
              dbDatabase={dbConfig.database}
              executionState={executionStates[domain]}
              onRunExecution={(mode, scriptsMap) => handleRunExecution(domain, mode, scriptsMap)}
              onSetExecutionMode={(mode) => handleSetExecutionMode(domain, mode)}
              onClearLogs={() => handleClearExecutionLogs(domain)}
              onAddLog={(level, message) => addExecutionLog(domain, level, message)}
              onRefreshData={() => refreshGridData()}
              onNavigateToGrid={(filter) => {
                if (filter) {
                  setStatusFilter(filter);
                  refreshGridData(1, pageSize, filter, searchQuery);
                }
                setCurrentTab('importer');
              }}
              onOpenDbConfig={() => setIsDbConfigOpen(true)}
              onOpenCleanDialog={() => setIsCleanDialogOpen(true)}
              onOpenClearStagedDialog={() => setIsClearStagedDialogOpen(true)}
            />
          )}

          {currentTab === 'scripts' && (
            <SqlScriptsView
              domain={domain}
              dbConnected={dbConnected}
              dbHost={dbConfig.host}
              dbDatabase={dbConfig.database}
              onRefreshData={() => refreshGridData()}
              onOpenDbConfig={() => setIsDbConfigOpen(true)}
              onDomainChange={handleDomainChange}
            />
          )}
          {currentTab === 'docs' && <DocumentationView />}
        </main>
      </div>

      {/* Database Connection Modal */}
      <ConnectionDialog
        open={isDbConfigOpen}
        onOpenChange={setIsDbConfigOpen}
        config={dbConfig}
        domain={domain}
        onSaveConfig={async (cfg) => {
          const res = await dbClient.connect(cfg);
          if (res.success) {
            setDbConfig(cfg);
            try {
              localStorage.setItem('dc_loader_last_active_config', JSON.stringify(cfg));
            } catch (_) {}
            setDbConnected(true);
            refreshGridData().catch((err) => console.warn('Grid refresh notice:', err));
            return { success: true };
          } else {
            setDbConnected(false);
            return { success: false, message: res.message };
          }
        }}
        onConnectionStatusChange={(status) => setDbConnected(status)}
        dbConnected={dbConnected}
        onDisconnect={handleDisconnect}
      />

      {/* Clean Tables Modal */}
      <CleanDatabaseDialog
        open={isCleanDialogOpen}
        onOpenChange={setIsCleanDialogOpen}
        domain={domain}
        dbConnected={dbConnected}
        dbHost={dbConfig.host}
        dbDatabase={dbConfig.database}
        onCleanComplete={async () => {
          await refreshGridData();
          const msg = domain === 'sales_orders'
            ? 'Sales order tables cleaned successfully.'
            : 'Inventory tables cleaned successfully.';
          setLastStagedInfo(msg);
        }}
      />

      {/* Ross Connect / Promotions Modals */}
      <ApplyPromotionsDialog
        open={isApplyPromotionsOpen}
        onOpenChange={setIsApplyPromotionsOpen}
        config={rossConnectConfig}
        companyCode={dbConfig.companyCode}
        onOpenSettings={() => setIsRossConnectSettingsOpen(true)}
        onStart={handlePromotionsStart}
        onComplete={handlePromotionsComplete}
        onDeactivated={(res) => {
          res.promotions.forEach((p) =>
            addExecutionLog(
              'sales_orders',
              p.applyStatus === 'DISABLED' || p.applyStatus === 'SIMULATED' ? 'info' : 'warn',
              `[Promotions] Deactivate ${p.promotionCode}: ${p.applyStatus}${p.applyStatusDesc ? ` - ${p.applyStatusDesc}` : ''}`
            )
          );
          addExecutionLog(
            'sales_orders',
            res.outcome === 'info' ? 'success' : res.outcome === 'warn' ? 'warn' : 'error',
            `[Promotions] ${res.message}`
          );
        }}
      />
      <InventoryAdjustmentDialog
        open={isInventoryAdjustmentOpen}
        onOpenChange={setIsInventoryAdjustmentOpen}
        config={rossConnectConfig}
        companyCode={dbConfig.companyCode}
        onOpenSettings={() => setIsRossConnectSettingsOpen(true)}
        onStart={handleInventoryAdjustmentStart}
        onComplete={handleInventoryAdjustmentComplete}
      />
      <RossConnectSettingsDialog
        open={isRossConnectSettingsOpen}
        onOpenChange={setIsRossConnectSettingsOpen}
        config={rossConnectConfig}
        companyCode={dbConfig.companyCode}
        onSave={(cfg) => {
          setRossConnectConfig(cfg);
          saveRossConnectConfig(cfg);
        }}
      />

      {/* Clear Staged Data Modal */}
      <ClearStagedDataDialog
        domain={domain}
        targetTable={activeCustomTable || undefined}
        open={isClearStagedDialogOpen}
        onOpenChange={setIsClearStagedDialogOpen}
        dbConnected={dbConnected}
        dbHost={dbConfig.host}
        dbDatabase={dbConfig.database}
        stagedRowsCount={counts.total}
        onClearComplete={handleClearStagedComplete}
      />

      {/* Custom Staging Table Management Modal (DDL Execute & Drop) */}
      <CustomTableDialog
        open={isCustomTableDialogOpen}
        onOpenChange={setIsCustomTableDialogOpen}
        dbConnected={dbConnected}
        activeTargetTable={activeCustomTable}
        onTableCreatedOrDropped={async (droppedTable) => {
          if (droppedTable && droppedTable === activeCustomTable) {
            handleDomainChange('inventory');
          } else {
            await refreshGridData();
          }
        }}
      />

      {/* Hardware Authorization & Activation Modal */}
      <ActivationModal
        open={isActivationOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            if (!licenseStatus.isActivated) {
              // Never allow dismissing activation when no valid license is active
              return;
            }
            setIsActivationOpen(false);
            if (licenseStatus.requiresAuth && !licenseStatus.isAuthenticated) {
              // Restore operator login lock so closing Change License cannot bypass auth
              setIsOperatorLoginOpen(true);
            }
          } else {
            setIsActivationOpen(true);
          }
        }}
        status={licenseStatus}
        canDismiss={licenseStatus.isActivated}
        onActivationSuccess={(newStatus) => {
          setLicenseStatus(newStatus);
          if (!newStatus.isActivated) {
            // Keep activation modal open after revoking a license
            setIsOperatorLoginOpen(false);
            setIsActivationOpen(true);
          } else {
            setIsActivationOpen(false);
            if (newStatus.requiresAuth && !newStatus.isAuthenticated) {
              setIsOperatorLoginOpen(true);
            }
          }
        }}
      />

      {/* Operator Credential Lock Modal (1 Person / Credential) */}
      <OperatorLoginModal
        open={isOperatorLoginOpen}
        status={licenseStatus}
        onLoginSuccess={(newStatus) => {
          setLicenseStatus(newStatus);
          setIsOperatorLoginOpen(false);
        }}
        onOpenActivation={() => {
          setIsOperatorLoginOpen(false);
          setIsActivationOpen(true);
        }}
      />
    </div>
  );
};
