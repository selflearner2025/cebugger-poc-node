// server.js
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const path = require('path');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(bodyParser.json());
app.use(express.static('public'));

// Mock data (same as before)
const mockData = {
  jenkins: [
    { id: 'build-542', timestamp: new Date(Date.now() - 300000).toISOString(), status: 'failed', stage: 'Terraform Apply', log: 'Error: resource "aws_vpc_endpoint" already exists\n  on vpc.tf line 41\n  resource aws_vpc_endpoint "s3_endpoint"', commit: 'd2f9ab', duration: '2m 34s' },
    { id: 'build-541', timestamp: new Date(Date.now() - 3600000).toISOString(), status: 'success', stage: 'Deploy', commit: 'a1b2c3', duration: '5m 12s' }
  ],
  kubernetes: [
    { id: 'pod-restart-001', timestamp: new Date(Date.now() - 180000).toISOString(), pod: 'api-service-7d9f8b', namespace: 'production', status: 'CrashLoopBackOff', restarts: 5, error: 'Failed to connect to VPC endpoint s3.amazonaws.com', lastLog: 'Error: ECONNREFUSED connecting to s3 endpoint' }
  ],
  terraform: [
    { id: 'apply-log-542', timestamp: new Date(Date.now() - 360000).toISOString(), action: 'apply', resource: 'aws_vpc_endpoint.s3_endpoint', change: 'subnet_range: 10.0.1.0/24 → 10.0.2.0/24', commit: 'd2f9ab', user: 'devops-bot' }
  ],
  prometheus: [
    { id: 'alert-001', timestamp: new Date(Date.now() - 120000).toISOString(), alert: 'HighPodRestartRate', severity: 'warning', message: 'Pod restart rate > 3/min for api-service', labels: { namespace: 'production', pod: 'api-service' } }
  ]
};

// analysis templates (as before) — trimmed for brevity but the same structure used previously
const analysisTemplates = {
  jenkins: {
    summary: 'Jenkins Build #542 failed during Terraform apply stage',
    rootCause: { primary: 'Build pipeline failed due to Terraform resource conflict', secondary: 'Triggered by commit d2f9ab attempting to create a resource already present in AWS' },
    evidence: [
      { id: 'jenkins-0', source: 'Jenkins Build #542', severity: 'error', text: 'Build failed at Terraform Apply stage', detail: 'Exit code 1: terraform apply returned error', timestamp: mockData.jenkins[0].timestamp },
      { id: 'jenkins-1', source: 'Jenkins Console Log', severity: 'error', text: 'Error: resource "aws_vpc_endpoint" already exists', detail: 'Conflict at vpc.tf line 41', timestamp: mockData.jenkins[0].timestamp },
      { id: 'git-0', source: 'Git Commit d2f9ab', severity: 'info', text: 'Commit d2f9ab by devops-bot', detail: 'Modified vpc.tf - changed subnet configuration', timestamp: new Date(Date.now() - 400000).toISOString() }
    ],
    suggestedActions: [
      { id: 'jenkins-act-0', priority: 'high', action: 'Inspect Jenkins logs and rerun pipeline with debug', command: 'Open Jenkins console for build #542', rationale: 'Get the full terraform apply output and confirm resource conflict' }
    ]
  },

  terraform: {
    summary: 'Terraform apply detected resource conflict for VPC endpoint',
    rootCause: { primary: 'VPC endpoint already exists in AWS but not tracked in Terraform state', secondary: 'State file likely out-of-sync' },
    evidence: [
      { id: 'terraform-0', source: 'Terraform Apply Log', severity: 'error', text: 'Resource already exists error', detail: 'aws_vpc_endpoint.s3_endpoint conflicts with existing resource vpce-abc123', timestamp: mockData.terraform[0].timestamp }
    ],
    suggestedActions: [
      { id: 'tf-act-0', priority: 'high', action: 'Import existing VPC endpoint', command: 'terraform import aws_vpc_endpoint.s3_endpoint vpce-abc123', rationale: 'Bring resource under Terraform management' }
    ]
  },

  kubernetes: {
    summary: 'Pod api-service-7d9f8b CrashLoopBackOff - connectivity to S3 failing',
    rootCause: { primary: 'App cannot reach VPC endpoint for S3', secondary: 'Network path appears broken after recent infra change' },
    evidence: [
      { id: 'k8s-0', source: 'Kubernetes Pod Status', severity: 'error', text: 'Pod in CrashLoopBackOff', detail: 'api-service restarted 5 times', timestamp: mockData.kubernetes[0].timestamp },
      { id: 'k8s-1', source: 'Pod Logs', severity: 'error', text: 'Connection refused to s3.amazonaws.com', detail: 'ECONNREFUSED', timestamp: mockData.kubernetes[0].timestamp }
    ],
    suggestedActions: [
      { id: 'k8s-act-0', priority: 'high', action: 'Test S3 connectivity from pod', command: 'kubectl exec -it api-service-7d9f8b -- curl -v https://s3.amazonaws.com', rationale: 'Confirm network from pod to S3' }
    ]
  },

  prometheus: {
    summary: 'Prometheus alert: HighPodRestartRate',
    rootCause: { primary: 'Pods failing health checks causing restart spikes', secondary: 'Likely triggered by connectivity or dependency failures' },
    evidence: [
      { id: 'prom-0', source: 'Prometheus Alert', severity: 'warning', text: 'HighPodRestartRate exceeded', detail: 'Restart rate 5/min', timestamp: mockData.prometheus[0].timestamp }
    ],
    suggestedActions: [
      { id: 'prom-act-0', priority: 'high', action: 'Inspect logs and metrics', command: 'Open Grafana dashboard for API Service', rationale: 'Find spikes and correlate' }
    ]
  }
};

// Utility to extract simple keywords from text
function extractKeywords(text = '') {
  const t = (text || '').toLowerCase();
  const kws = [];
  if (t.includes('vpc') || t.includes('vpce') || t.includes('vpc_endpoint')) kws.push('vpc_endpoint');
  if (t.includes('s3') || t.includes('s3.amazonaws.com')) kws.push('s3');
  if (t.includes('terraform')) kws.push('terraform');
  if (t.includes('jenkins') || t.includes('build')) kws.push('jenkins');
  if (t.includes('pod') || t.includes('crashloop')) kws.push('kubernetes');
  if (t.includes('5xx') || t.includes('restart')) kws.push('errors');
  if (t.includes('d2f9ab') || t.includes('commit')) kws.push('commit:d2f9ab');
  return [...new Set(kws)];
}

// Helper to compute a very simple correlation score and justification
function computeCorrelation(primaryEvidence, otherEvidence) {
  // collect keywords from primary evidence text/details
  const primaryText = ((primaryEvidence.text||'') + ' ' + (primaryEvidence.detail||'')).toLowerCase();
  const primaryKws = extractKeywords(primaryText);

  // collect keywords from other evidence
  const otherText = ((otherEvidence.text||'') + ' ' + (otherEvidence.detail||'')).toLowerCase();
  const otherKws = extractKeywords(otherText);

  // count overlaps
  const overlap = primaryKws.filter(k => otherKws.includes(k));
  let score = Math.min(100, Math.max(20, 20 + overlap.length * 30)); // base 20, +30 per match
  const justification = [];
  if (overlap.length) justification.push(`matched: ${overlap.join(', ')}`);
  // timestamp proximity (within 10 minutes)
  try {
    const t1 = new Date(primaryEvidence.timestamp);
    const t2 = new Date(otherEvidence.timestamp);
    const diff = Math.abs(t1 - t2) / 1000;
    if (diff < 600) { score = Math.min(100, score + 10); justification.push('time proximity'); }
  } catch(e){}
  if (justification.length === 0) justification.push('heuristic similarity');
  return { score, justification: justification.join('; ') };
}

// basic buildAnalysisFor helper
function buildAnalysisFor(toolName, primaryToolName) {
  const tpl = analysisTemplates[toolName] || {};
  const evidence = (tpl.evidence || []).map(e => ({
    id: e.id || `${toolName}-${Math.random().toString(36).slice(2,6)}`,
    source: e.source || toolName,
    severity: e.severity || 'info',
    text: e.text || '',
    detail: e.detail || '',
    timestamp: e.timestamp || new Date().toISOString()
  }));

  return {
    id: `analysis-${toolName}-${Date.now()}`,
    toolType: toolName,
    summary: tpl.summary || '',
    summaryDetail: (tpl.rootCause && tpl.rootCause.secondary) ? tpl.rootCause.secondary : '',
    rootCause: tpl.rootCause || {},
    evidence,
    suggestedActions: tpl.suggestedActions || [],
    confidence: toolName === primaryToolName ? 'high' : 'medium'
  };
}

// endpoints
app.get('/api/sources', (req, res) => {
  res.json({ jenkins: mockData.jenkins.length, kubernetes: mockData.kubernetes.length, terraform: mockData.terraform.length, prometheus: mockData.prometheus.length });
});

app.post('/api/incidents', (req, res) => {
  res.json({ success: true, incident: { ...req.body, id: `incident-${Date.now()}`, savedAt: new Date().toISOString() } });
});

app.get('/api/incidents', (req, res) => res.json([]));
app.post('/api/feedback', (req, res) => res.json({ success: true }));

// analyze: returns primaryAnalysis, comparisons, and correlated with justification
app.post('/api/analyze', (req, res) => {
  const { query = '', tool: requestedTool } = req.body || {};
  const inferTool = (q) => {
    const qq = (q || '').toLowerCase();
    if (qq.includes('jenkins') || qq.includes('build') || qq.includes('ci')) return 'jenkins';
    if (qq.includes('terraform') || qq.includes('tf')) return 'terraform';
    if (qq.includes('kubernetes') || qq.includes('k8s') || qq.includes('pod')) return 'kubernetes';
    if (qq.includes('prometheus') || qq.includes('alert')) return 'prometheus';
    return 'prometheus'; // default for this demo
  };

  const primaryTool = requestedTool ? String(requestedTool).toLowerCase() : inferTool(query);
  const tools = ['terraform','jenkins','kubernetes','prometheus'];
  const comparisons = tools.map(t => buildAnalysisFor(t, primaryTool));
  const primaryAnalysis = comparisons.find(c => c.toolType === primaryTool) || comparisons[0];

  // build correlated list: for each OTHER tool, evaluate best-evidence match vs any primary evidence
  const correlated = [];
  const primaryEvidences = primaryAnalysis.evidence || [];
  comparisons.forEach(comp => {
    if (comp.toolType === primaryTool) return;
    // compute best matching evidence pair between primary and this comp
    let best = { score: 0, justification: '', primaryEv: null, otherEv: null };
    (comp.evidence || []).forEach(otherEv => {
      (primaryEvidences || []).forEach(primaryEv => {
        const { score, justification } = computeCorrelation(primaryEv, otherEv);
        if (score > best.score) best = { score, justification, primaryEv, otherEv };
      });
    });
    // fallback heuristics: if no primary evidence, use template matching on summary texts
    if (!best.primaryEv) {
      // simple text overlap approach
      const primaryTxt = (primaryAnalysis.summary + ' ' + primaryAnalysis.summaryDetail).toLowerCase();
      const otherTxt = (comp.summary + ' ' + (comp.summaryDetail||'')).toLowerCase();
      const shared = [];
      const smallKws = ['vpc','s3','endpoint','terraform','pod','restart','5xx','commit'];
      smallKws.forEach(k => { if (primaryTxt.includes(k) && otherTxt.includes(k)) shared.push(k); });
      if (shared.length) {
        best.score = Math.min(80, 30 + shared.length * 20);
        best.justification = `matched summary: ${shared.join(', ')}`;
      } else {
        best.score = 35;
        best.justification = 'heuristic similarity';
      }
    }

    correlated.push({
      source: comp.toolType,
      message: comp.summary,
      score: best.score,
      justification: best.justification,
      evidenceRefs: (best.otherEv && best.otherEv.id) ? [best.otherEv.id] : (comp.evidence || []).map(e => e.id)
    });
  });

  // sort correlated by score descending
  correlated.sort((a,b) => b.score - a.score);

  setTimeout(() => {
    res.json({
      requestedTool: primaryTool,
      primaryAnalysis,
      comparisons,
      correlated,
      timestamp: new Date().toISOString(),
      queryReceived: query
    });
  }, 300);
});

app.get('/api/event/:id', (req, res) => {
  const id = (req.params.id || '').toLowerCase();
  for (const [k, arr] of Object.entries(mockData)) {
    for (const it of arr) {
      if ((it.id||'').toLowerCase() === id) return res.json({ id: it.id, source: k, detail: it });
    }
  }
  res.status(404).json({ error: 'Event not found' });
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`Cebugger mock API running at http://localhost:${PORT}`));
