"""
Builds src/assets/data/ramp-insights.json for the dashboard's AI Insights tab.

Sources (the authoritative figures; the RAMP database is used only for program and participant counts):
  * MPR workbook  - each agency's own sheet (CoI, NIMSME, IIT, TGTPC1 = TGTPC-4, TGTPC2 = TGTPC-10, TIHCL,
                    RICH = RICH-6A + RICH-6B, ALEAP, WE Hub, CITD&CIPET); 12 agencies as named in Consolidation:
                    physical targets and achievements (Master omits some participant rows)
                  - "Master" sheet: financial rows, used to split expenditure into training / salaries / other
                  - "Consolidation" sheet: budget, releases and expenditure per component
  * Udyam workbook - district-wise Udyam registrations at the start of RAMP and now

Usage (from the repo root, run monthly when a new MPR arrives):
  python -I tools/insights/extract_insights_data.py "documents/MPR-Oct 2026_IAs_V01.xlsx" \
      "documents/Udyam Nos_13 La_Dec'26_district wise.xlsx" src/assets/data/ramp-insights.json

The JSON can also be edited by hand (e.g. to correct a target); the dashboard reads it at runtime,
so a redeploy of the asset is enough. Keys under "state" are not in the MPR and are kept from the
existing JSON when it exists.
"""
import json
import os
import re
import sys

import openpyxl

# Master sheet columns
COL = dict(sn=1, label=2, target=3, prev=4, month=5, cum=6, benefitted=8, approved=9, exp_prev=10, exp_month=11, exp_cum=12)

# Agency sections in the Master sheet, by the component title in column B (in sheet order).
SECTIONS = [
    ('COI', r'^Consolidated MSME Database'),
    ('NIMSME', r'^Setting up of Enterprise Development'),
    ('IITH', r'^Center of Design Excellence'),
    ('TGTPC4', r'^Import Substitution'),
    ('TIHCL', r'^Reviving distressed'),
    ('RICH6A', r'^Mapping Energy Intensive'),
    ('RICH6B', r'^Greening MSMEs'),
    ('ALEAP', r'^SHGs and startups'),
    ('WEHUB', r'^Women acceleration'),
    ('TGTPC10', r'^Identification & Development of MSME Exp'),
    ('CITD', r'^Benchmarking study'),
    ('CIPET', r'^CIPET-Sectoral'),
    (None, r'^IEC @'),
]

AGENCIES = {
    'COI': dict(name='Directorate of Industries (CoI)', short='CoI', intervention='Consolidated MSME Database',
                aliases=['coi', 'commissionerate of industries', 'directorate of industries', 'industries department']),
    'NIMSME': dict(name='NI-MSME', short='NI-MSME', intervention='Enterprise Development Centres (EDCs)',
                   aliases=['nimsme', 'ni msme', 'ni-msme', 'national institute for msme', 'national institute of msme']),
    'IITH': dict(name='IIT Hyderabad', short='IIT-H', intervention='Center of Design Excellence (CoDE)',
                 aliases=['iit', 'iith', 'iit hyderabad', 'indian institute of technology']),
    'TGTPC4': dict(name='TGTPC - 4', short='TGTPC-4', intervention='Import Substitution',
                   aliases=['tgtpc - 4', 'tgtpc 4', 'tgtpc4', 'tgtpc is', 'import substitution', 'tgtpc', 'trade promotion']),
    'TIHCL': dict(name='TIHCL', short='TIHCL', intervention='Reviving Distressed MSMEs',
                  aliases=['tihcl', 'telangana industrial health clinic']),
    'RICH6A': dict(name='RICH - 6A', short='RICH-6A', intervention='Mapping Energy-intensive MSME Clusters',
                   aliases=['rich - 6a', 'rich 6a', 'rich6a', 'energy intensive', 'rich', 'research and innovation circle']),
    'RICH6B': dict(name='RICH - 6B', short='RICH-6B', intervention='Greening MSMEs (Green Pioneer Support)',
                   aliases=['rich - 6b', 'rich 6b', 'rich6b', 'greening', 'rich', 'research and innovation circle']),
    'ALEAP': dict(name='ALEAP', short='ALEAP', intervention='SHGs & Startups to MSMEs',
                  aliases=['aleap', 'association of lady entrepreneurs']),
    'WEHUB': dict(name='WE Hub', short='WE Hub', intervention='Women Acceleration Program',
                  aliases=['we hub', 'wehub', 'we-hub', 'women entrepreneurs hub']),
    'TGTPC10': dict(name='TGTPC - 10', short='TGTPC-10', intervention='Export Development of MSMEs',
                    aliases=['tgtpc - 10', 'tgtpc 10', 'tgtpc10', 'tgtpc ep', 'export', 'tgtpc', 'trade promotion']),
    'CITD': dict(name='CITD', short='CITD', intervention='Sectoral Technology Benchmarking',
                 aliases=['citd', 'central institute of tool design']),
    'CIPET': dict(name='CIPET', short='CIPET', intervention='Sectoral Technology Benchmarking (Plastics)',
                  aliases=['cipet', 'central institute of petrochemicals']),
}

# Consolidation rows -> agency (column C, compared without spaces or punctuation: "TGTPC - 4" -> tgtpc4).
CONSOLIDATION_AGENCY = {
    'coi': 'COI', 'nimsme': 'NIMSME', 'iithyderabad': 'IITH', 'tgtpc4': 'TGTPC4', 'tihcl': 'TIHCL',
    'rich6a': 'RICH6A', 'rich6b': 'RICH6B', 'aleap': 'ALEAP', 'wehub': 'WEHUB', 'tgtpc10': 'TGTPC10',
    'citd': 'CITD', 'cipet': 'CIPET',
}

# Each agency's own sheet in the MPR workbook. It carries participant rows that the Master sheet leaves out
# (e.g. WE Hub boot-camp participants 1,500 / 4,444), so physical progress is read from here.
AGENCY_SHEETS = {
    'COI': ['CoI'], 'NIMSME': ['NIMSME'], 'IITH': ['IIT'], 'TGTPC4': ['TGTPC1'], 'TIHCL': ['TIHCL'],
    'RICH6A': ['RICH'], 'RICH6B': ['RICH'], 'ALEAP': ['ALEAP'], 'WEHUB': ['WE Hub'], 'TGTPC10': ['TGTPC2'],
    'CITD': ['CITD&CIPET'], 'CIPET': ['CITD&CIPET'],
}
# Sheets shared by two agencies: (label where the second agency's block starts, first agency, second agency).
SHARED_SHEET_SPLIT = {
    'CITD&CIPET': (r'^CIPET-Sectoral', 'CITD', 'CIPET'),
    'RICH': (r'^Greening MSMEs', 'RICH6A', 'RICH6B'),
}

# Key performance indicators per agency, matched on the label column of the agency's sheet.
# kind: programs (training / workshops / sessions), participants (people or MSMEs attending programs or
#       directly supported), deliverable (non-training outputs). Optional 5th item "nth" picks the n-th match
#       (0-based) when a label repeats; an optional 6th item 'Master' reads the Master sheet instead.
INDICATORS = [
    # CoI's own sheet records 40 (officials trained) in the programs column; Master has 8 programs, 40 benefitted.
    ('COI', 'programs', 'Training of Government officials', r'^Training and Capacity building of Govern', 0, 'Master'),
    ('NIMSME', 'programs', 'MSME training sessions (thematic)', r'^i\) No of Programs'),
    ('NIMSME', 'participants', 'MSMEs trained (thematic sessions)', r'^ii\) No\. of MSMEs'),
    ('NIMSME', 'programs', 'BDS mobilisation programs', r'^iii\) No\. of Programs'),
    ('NIMSME', 'participants', 'MSMEs in BDS drives', r'^i\) No of MSMEs'),
    ('NIMSME', 'programs', 'State-level capacity building (DICs/IAs)', r'^i\) No\. of State level'),
    ('NIMSME', 'programs', 'District-level capacity building (DICs/IAs)', r'^iii\) No\. of district level'),
    ('NIMSME', 'programs', 'State-level handholding workshops', r'^i\) No of Workshops at State Level'),
    ('NIMSME', 'programs', 'District-level handholding workshops', r'^ii\) No\. of Workshops at Dist Level'),
    ('NIMSME', 'participants', 'MSMEs in handholding workshops', r'^iii\) No\. of MSMEs'),
    ('NIMSME', 'deliverable', 'EDCs set up (physical infrastructure)', r'^Physical Infrastructure facilities'),
    ('NIMSME', 'deliverable', 'Knowledge videos produced', r'^i\) No of Videos'),
    ('NIMSME', 'deliverable', 'Knowledge documents produced', r'^ii\) No\. of documents'),
    ('IITH', 'programs', 'Skill development workshops', r'^Skill Development Workshop'),
    ('IITH', 'participants', 'MSMEs in skill workshops', r'^No\. of MSMEs', 0),
    ('IITH', 'programs', 'Awareness workshops / outreach', r'^Awareness Workshop'),
    ('IITH', 'participants', 'MSMEs in awareness workshops', r'^NO of MSMEs', 0),
    ('IITH', 'programs', 'Hackathons', r'^Hackathons'),
    ('IITH', 'participants', 'MSMEs in hackathons', r'^No\. of MSMEs', 3),
    ('IITH', 'deliverable', 'Craft documentation', r'^Craft Documentation'),
    ('IITH', 'deliverable', 'Design audits (consultancy)', r'^MSME design consultancy'),
    ('IITH', 'deliverable', 'Startup incubation & mentorship', r'^MSME / Startup Incubation'),
    ('TGTPC4', 'programs', 'Stakeholder meetings / awareness programs', r'^Stakeholder Meetings/Awareness'),
    ('TGTPC4', 'participants', 'Stakeholder meeting participants', r'^No\. of Participants'),
    ('TGTPC4', 'deliverable', 'Import-substitution prototypes', r'^No of Prototypes', 0),
    ('TGTPC10', 'programs', 'Export awareness meetings (phase I)', r'^Awareness - stakeholder meetings', 0),
    ('TGTPC10', 'programs', 'Export awareness meetings (phase II)', r'^Awareness - stakeholder meetings', 1),
    ('TGTPC10', 'programs', 'Export awareness meetings (phase III)', r'^Awareness - stakeholder meetings', 2),
    ('TGTPC10', 'programs', 'Reverse buyer-seller meets (phase I)', r'^Organize RBSMs', 0),
    ('TGTPC10', 'participants', 'MSMEs in buyer-seller meets', r'^Participation of MSMEs', 0),
    ('TGTPC10', 'deliverable', 'Export MoUs executed', r'^No of MoUs executed', 0),
    ('TIHCL', 'programs', 'Training & workshops', r'^Training & Workshops'),
    ('TIHCL', 'participants', 'MSMEs in training & workshops', r'^No\. of MSMEs', 0),
    ('TIHCL', 'participants', 'MSMEs extended debt finance', r'^No of MSMEs extended Debt finance'),
    ('TIHCL', 'deliverable', 'Applications received from MSMEs', r'^No of applications received'),
    ('TIHCL', 'deliverable', 'Units visited', r'^No\. of units visited'),
    ('RICH6A', 'programs', 'Brainstorming consultation workshops', r'^Brainstorming Consultation'),
    ('RICH6A', 'programs', 'Stakeholder consultation workshops', r'^Stakeholder Consulation'),
    ('RICH6A', 'participants', 'Stakeholder workshop participants', r'^No\. of Participants$'),
    ('RICH6B', 'programs', 'Round-table discussions', r'^Conducting Round table'),
    ('RICH6B', 'participants', 'Round-table participants', r'^No\. of Participants$', 0),
    ('RICH6B', 'programs', 'Onboarding kickoff meeting', r'^Kickoff meeting'),
    ('RICH6B', 'programs', 'Green awareness sessions', r'^Conduct awareness sessions'),
    ('RICH6B', 'participants', 'Awareness session participants', r'^No\. of participants$', 1),
    ('RICH6B', 'participants', 'MSMEs with RECP assessments', r'^Conduct RECP Assessments'),
    ('RICH6B', 'deliverable', 'MSMEs onboarded for RECP assessment', r'^Onboard 2000 MSMEs'),
    ('RICH6A', 'deliverable', 'Clusters geo-mapped', r'^Geo Spatial Mapping', 0),
    ('RICH6B', 'deliverable', 'Cluster playbooks & tech compendia', r'^Develop cluster wise playbook'),
    ('ALEAP', 'programs', 'Awareness programs', r'^Awareness Program about the project'),
    ('ALEAP', 'participants', 'MSMEs in awareness programs', r'^No\. of MSMEs', 0),
    ('ALEAP', 'programs', 'ESDPs for startups (15-day)', r'^No of programs', 0),
    ('ALEAP', 'participants', 'Startups trained', r'^No\. of Sta?r?tups'),
    ('ALEAP', 'programs', 'ESDPs for SHGs (15-day)', r'^No of programs', 1),
    ('ALEAP', 'participants', 'SHG members trained', r'^No\. of SHGs? Members'),
    ('ALEAP', 'programs', 'Training of Trade Counsellors (ToT)', r'^Training of (MSME / )?Trade Counsellors'),
    ('ALEAP', 'deliverable', 'SHGs & startups formalised (Udyam)', r'^No\. of SHGs and Startups formalised'),
    ('ALEAP', 'deliverable', 'Mentoring for business facilitation', r'^Mentoring for Business facilitation'),
    ('ALEAP', 'deliverable', 'Market access achieved', r'^No\. of persons accessed to the Market'),
    # WE Hub's sheet counts only boot camps as "No. of programs"; MOOC sessions, visits and events are other outputs.
    # WE Hub's sheet counts only boot camps as "No. of programs"; MOOC sessions, visits and events are other outputs.
    ('WEHUB', 'programs', 'Boot camps', r'^Boot ?camps'),
    ('WEHUB', 'participants', 'Boot camp participants', r'^No\. of Participants', 0),
    ('WEHUB', 'deliverable', 'Exposure visits', r'^Exposure visits'),
    ('WEHUB', 'deliverable', "Women entrepreneurs' symposium", r'^Women enterprenuers Sympsium'),
    ('WEHUB', 'deliverable', 'MOOC sessions', r'^MooC programs'),
    ('WEHUB', 'deliverable', 'Demo-day training programs', r'^Demo Day presentation'),
    ('WEHUB', 'deliverable', 'Entrepreneurs in capacity building', r'^Capacity building of enterprenuers'),
    ('WEHUB', 'deliverable', 'Women entrepreneurs supported', r'^No\. of Women Entrepreneurs'),
    ('WEHUB', 'deliverable', 'Mentors & service providers onboarded', r'^Mentors and Service Providers'),
    ('WEHUB', 'deliverable', 'Market access & networking', r'^Market Access & Networking'),
    ('CITD', 'programs', 'Orientation programs', r'^Orientation programs'),
    ('CITD', 'programs', 'Brainstorming sessions', r'^Brainstorming session'),
    ('CITD', 'participants', 'MSME units visited', r'^Visits to Sector specific MSME Units'),
    ('CITD', 'deliverable', 'Benchmarking study reports', r'^Benchmarking Study Report'),
    ('CIPET', 'programs', 'Orientation programs', r'^Orientation programs'),
    ('CIPET', 'programs', 'Brainstorming sessions', r'^Brainstorming session'),
    ('CIPET', 'participants', 'MSME units visited', r'^Visits to Sector specific MSME Units'),
    ('CIPET', 'deliverable', 'Thrust sectors identified', r'^Identification of thrust sectors'),
]

SALARY = re.compile(r'salar|staff|team member|manpower|hiring|project team', re.I)
TRAINING = re.compile(r'training|workshop|program|session|boot ?camp|awareness|orientation|esdp|capacity|mooc|'
                      r'brainstorm|round table|symposium|exposure|hackathon|stakeholder|counsellor|rbsm|outreach', re.I)
NOT_LEAF = re.compile(r'^(sub ?total|total|grand total|citd total|cipet total)', re.I)


def num(v):
    """Numeric cell value, or None for blanks / NA / '-' / #REF!."""
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(',', '')
    try:
        return float(s)
    except ValueError:
        return None


def clean(v):
    return re.sub(r'[​\xa0]', ' ', str(v or '')).strip()


def section_rows(ws):
    """[(agency, first_row, last_row)] for each section of the Master sheet."""
    starts = []
    for r in range(4, ws.max_row + 1):
        label = clean(ws.cell(r, COL['label']).value)
        for agency, pattern in SECTIONS:
            if re.search(pattern, label, re.I) and not any(s[1] == pattern for s in starts):
                starts.append((agency, pattern, r))
                break
    out = []
    for i, (agency, _, r) in enumerate(starts):
        end = starts[i + 1][2] - 1 if i + 1 < len(starts) else ws.max_row
        if agency:
            out.append((agency, r, end))
    return out


def sheet_layout(ws):
    """Column numbers of an agency sheet (WE Hub's are shifted one to the right) and its physical-progress rows."""
    for hr in range(1, 8):
        heads = {c: clean(ws.cell(hr, c).value).lower() for c in range(1, 16)}
        target = next((c for c, h in heads.items() if h.startswith('total target')), None)
        if target:
            break
    else:
        raise ValueError(f'No "Total target" header in sheet {ws.title}')
    find = lambda text: next(c for c, h in heads.items() if c > target and text in h)
    cols = dict(label=target - 1, target=target, prev=find('upto last month'), month=find('during the month'),
                cum=find('cumulative'))
    last = ws.max_row
    for r in range(hr + 1, ws.max_row + 1):
        if any(clean(ws.cell(r, c).value).lower() == 'outcomes' for c in range(1, 5)):
            last = r - 1
            break
    return cols, hr + 1, last


def physical_values(ws, cols, r):
    prev, month, cum = (num(ws.cell(r, cols[k]).value) for k in ('prev', 'month', 'cum'))
    if cum is None and (prev is not None or month is not None):
        cum = (prev or 0) + (month or 0)
    return dict(target=num(ws.cell(r, cols['target']).value), prev=prev, month=month, cum=cum)


def agency_rows(wb):
    """{agency: [(sheet, cols, row), ...]} over each agency's own sheet(s), in sheet order."""
    out = {}
    for code, sheets in AGENCY_SHEETS.items():
        out[code] = []
        for name in sheets:
            ws = wb[name]
            cols, first, last = sheet_layout(ws)
            rows = list(range(first, last + 1))
            if name in SHARED_SHEET_SPLIT:
                pattern, before, _ = SHARED_SHEET_SPLIT[name]
                cut = next(r for r in rows if re.search(pattern, clean(ws.cell(r, cols['label']).value), re.I))
                rows = [r for r in rows if (r < cut) == (code == before)]
            out[code].extend((ws, cols, r) for r in rows)
    return out


def row_values(ws, r):
    v = {k: ws.cell(r, c).value for k, c in COL.items()}
    prev, month, cum = num(v['prev']), num(v['month']), num(v['cum'])
    if cum is None and (prev is not None or month is not None):
        cum = (prev or 0) + (month or 0)
    return dict(label=clean(v['label']), target=num(v['target']), prev=prev, month=month, cum=cum,
                approved=num(v['approved']), expPrev=num(v['exp_prev']), expMonth=num(v['exp_month']),
                expCum=num(v['exp_cum']), row=r)


def extract_mpr(path):
    wb = openpyxl.load_workbook(path, data_only=True)
    ws = wb['Master']
    period = clean(ws.cell(1, 1).value)
    m = re.search(r'month of\s+(.+)$', period, re.I)
    period = m.group(1).replace(',', '').strip() if m else period
    sections = section_rows(ws)

    agencies = {k: dict(code=k, **v, indicators=[], expenditureSplit=dict(training=0.0, salaries=0.0, other=0.0),
                        finance={}) for k, v in AGENCIES.items()}

    # Indicators: from each agency's own sheet (or Master where flagged)
    own = agency_rows(wb)
    for spec in INDICATORS:
        code, kind, label, pattern = spec[:4]
        nth = spec[4] if len(spec) > 4 else 0
        if len(spec) > 5 and spec[5] == 'Master':
            hits = [(ws, COL, r) for a, s, e in sections if a == code for r in range(s, e + 1)]
        else:
            hits = own[code]
        hits = [h for h in hits if re.search(pattern, clean(h[0].cell(h[2], h[1]['label']).value), re.I)]
        if len(hits) <= nth:
            print(f'WARN indicator not found: {code} / {label}', file=sys.stderr)
            continue
        sheet, cols, r = hits[nth]
        v = physical_values(sheet, cols, r)
        if v['target'] is None:
            print(f'WARN indicator without a target: {code} / {label} ({sheet.title} row {r})', file=sys.stderr)
            continue
        letter = openpyxl.utils.get_column_letter(cols['label'])
        agencies[code]['indicators'].append(dict(kind=kind, label=label, target=v['target'], prevMonth=v['prev'] or 0,
                                                 duringMonth=v['month'] or 0, cumulative=v['cum'] or 0,
                                                 source=f"{sheet.title}!{letter}{r}"))

    # Expenditure split (leaf rows only), later scaled to the Consolidation total.
    for code, s, e in sections:
        for r in range(s + 1, e + 1):
            v = row_values(ws, r)
            if not v['label'] or NOT_LEAF.search(v['label']) or not v['expCum'] or v['expCum'] <= 0:
                continue
            head = 'salaries' if SALARY.search(v['label']) else 'training' if TRAINING.search(v['label']) else 'other'
            agencies[code]['expenditureSplit'][head] += v['expCum']

    # Finance from Consolidation (Rs crore)
    wc = wb['Consolidation']
    for r in range(3, wc.max_row + 1):
        code = CONSOLIDATION_AGENCY.get(re.sub(r'[^a-z0-9]+', '', clean(wc.cell(r, 3).value).lower()))
        if not code:
            continue
        f = agencies[code]['finance']
        vals = dict(budget=num(wc.cell(r, 4).value), released=num(wc.cell(r, 7).value),
                    spentUptoLastMonth=num(wc.cell(r, 8).value), spentDuringMonth=num(wc.cell(r, 9).value),
                    spent=num(wc.cell(r, 10).value))
        for k, val in vals.items():
            f[k] = round(f.get(k, 0) + (val or 0), 4)
    # CIPET has no separate budget line: CITD's Rs 5 Cr covers both institutes (Master: 2.5 Cr each).
    if not agencies['CIPET']['finance'].get('budget'):
        for code in ('CITD', 'CIPET'):
            agencies[code]['finance']['budget'] = 2.5

    for a in agencies.values():
        split, total = a['expenditureSplit'], a['finance'].get('spent', 0)
        leaf = sum(split.values())
        a['expenditureSplit'] = {k: round(v / leaf * total, 4) if leaf else 0 for k, v in split.items()}
        if not leaf and total:
            a['expenditureSplit']['other'] = round(total, 4)

    grand = None
    for r in range(3, wc.max_row + 1):
        if clean(wc.cell(r, 2).value).lower() == 'grand total':
            grand = dict(budget=num(wc.cell(r, 4).value), released=num(wc.cell(r, 7).value),
                         spentUptoLastMonth=num(wc.cell(r, 8).value), spentDuringMonth=num(wc.cell(r, 9).value),
                         spent=num(wc.cell(r, 10).value))
        if clean(wc.cell(r, 2).value).lower().startswith('iec'):
            iec = dict(budget=num(wc.cell(r, 4).value), released=num(wc.cell(r, 7).value), spent=num(wc.cell(r, 10).value))
    benefitted = None
    for r in range(ws.max_row, 3, -1):
        if clean(ws.cell(r, COL['label']).value).lower() == 'grand total':
            benefitted = num(ws.cell(r, COL['benefitted']).value)
            break
    return period, list(agencies.values()), grand, iec, benefitted, wb


def extract_udyam(path):
    ws = openpyxl.load_workbook(path, data_only=True).worksheets[0]
    title = clean(ws.cell(1, 1).value)
    start_label, current_label = clean(ws.cell(2, 3).value), clean(ws.cell(2, 4).value)
    rows = []
    for r in range(4, ws.max_row + 1):
        name, start, current = clean(ws.cell(r, 2).value), num(ws.cell(r, 3).value), num(ws.cell(r, 4).value)
        if not name or name.lower() == 'grand total' or start is None or current is None:
            continue
        rows.append(dict(district=name.title(), start=int(start), current=int(current)))
    return dict(title=title, startLabel=start_label, currentLabel=current_label, districts=rows)


# MetaReqData agency labels -> agency codes.
META_AGENCY = {
    'COI': 'COI', 'NIMSME': 'NIMSME', 'IITH': 'IITH', 'IIT HYD': 'IITH', 'TIHCL': 'TIHCL',
    'RICH_6A': 'RICH6A', 'RICH_6B': 'RICH6B', 'ALEAP': 'ALEAP', 'WEHUB': 'WEHUB', 'WE HUB': 'WEHUB',
    'CITD': 'CITD', 'CIPET': 'CIPET', 'TGTPC_IS': 'TGTPC4', 'TGTPC_EP': 'TGTPC10', 'IS_TGTPC': 'TGTPC4', 'RBSM_TGTPC': 'TGTPC10',
}


def squash(s):
    return re.sub(r'[^a-z0-9]+', '', str(s or '').lower())


# Spelling fixes for labels shown on screen (matching uses the raw text, with typo tolerance).
TYPO_FIXES = {
    'trainiing': 'training', 'officilas': 'officials', 'enterprenuers': 'entrepreneurs', 'sympsium': 'symposium',
    'consulation': 'consultation', 'plotform': 'platform', 'priliminary': 'preliminary', 'reposltory': 'repository',
    'acheived': 'achieved', 'assessmenets': 'assessments', 'metholody': 'methodology', 'repot': 'report',
    'statups': 'startups', 'mislenious': 'miscellaneous', 'intergration': 'integration', 'curriculam': 'curriculum',
    'enablementof': 'enablement of', 'candida': 'candidates', 'regisrations': 'registrations',
}


def display_label(s):
    """Label for the dashboard: spelling fixed, MPR numbering ("ii) ", "a. ") and trailing colons removed."""
    s = re.sub(r'^\s*(?:[ivx]+|[a-z])[.)]\s+', '', clean(s), flags=re.I)

    def fix(m):
        word = m.group(0)
        repl = TYPO_FIXES.get(word.lower())
        if not repl:
            return word
        return repl.capitalize() if word[0].isupper() else repl
    return re.sub(r'[A-Za-z]+', fix, s).rstrip(' :')


def meta_rows(ws):
    """Data rows of a MetaReqData sheet as (row, agency label). A row with no agency takes the next row's
    agency (row 134 of "Non Training" is RBSM_TGTPC's inception report, Rs 0.25 Cr as in MPR TGTPC2)."""
    rows = [r for r in range(3, ws.max_row + 1) if any(ws.cell(r, c).value not in (None, '') for c in range(2, 6))]
    out = []
    for i, r in enumerate(rows):
        label = clean(ws.cell(r, 1).value)
        if not label:
            label = next((clean(ws.cell(n, 1).value) for n in rows[i + 1:] if clean(ws.cell(n, 1).value)), '')
        out.append((r, label))
    return out


def extract_targets(path, mpr_wb):
    """Training and non-training targets from MetaReqData.xlsx. Its budget columns are not used (several
    cells hold percentages or wrong amounts); money comes from the MPR Consolidation sheet."""
    wb = openpyxl.load_workbook(path, data_only=True)
    training_ws = next(ws for ws in wb.worksheets if ws.title.strip().lower() == 'training')
    non_ws = next(ws for ws in wb.worksheets if ws.title.strip().lower() == 'non training')

    training = []
    for r, label in meta_rows(training_ws):
        code = META_AGENCY.get(label.upper())
        if not code:
            print(f'WARN unknown agency "{label}" in Training row {r}', file=sys.stderr)
            continue
        activity = clean(training_ws.cell(r, 2).value)
        training.append(dict(agency=code, group=label, activity=display_label(activity),
                             subActivity=display_label(training_ws.cell(r, 3).value) or display_label(activity),
                             programs=num(training_ws.cell(r, 4).value) or 0,
                             participants=num(training_ws.cell(r, 5).value) or 0,
                             source=f'{training_ws.title.strip()}!A{r}'))

    # Non-training achievements: the same label in the agency's own MPR sheet (MetaReqData copies MPR labels).
    own = agency_rows(mpr_wb)
    # MetaReqData lists rows in MPR order, so repeated labels ("Processed", "Achieved") are matched in sequence:
    # search after the agency's previous match first and never reuse an MPR row.
    cursor = {code: -1 for code in own}
    used = set()

    def same_label(text, key):
        if not text or not key:
            return False
        short, long_ = sorted((text, key), key=len)
        return text == key or (len(short) >= 12 and long_.startswith(short))

    non_training = []
    for r, label in meta_rows(non_ws):
        code = META_AGENCY.get(label.upper())
        if not code:
            print(f'WARN unknown agency "{label}" in Non Training row {r}', file=sys.stderr)
            continue
        activity = clean(non_ws.cell(r, 2).value)
        sub_cell = non_ws.cell(r, 3).value
        # A few rows hold the target in the sub-activity column (e.g. ALEAP preliminary survey: 15000).
        if num(sub_cell) is not None:
            sub, target = activity, num(sub_cell)
        else:
            sub, target = clean(sub_cell) or activity, num(non_ws.cell(r, 4).value)
        if target is None:
            continue
        achieved, source = None, None
        key = squash(sub)
        rows = own[code]
        order = list(range(cursor[code] + 1, len(rows))) + list(range(0, cursor[code] + 1))
        for i in order:
            sheet, cols, row = rows[i]
            if (sheet.title, row) in used or not same_label(squash(sheet.cell(row, cols['label']).value), key):
                continue
            v = physical_values(sheet, cols, row)
            if v['cum'] is not None:
                achieved = v['cum']
                source = f"{sheet.title}!{openpyxl.utils.get_column_letter(cols['label'])}{row}"
                used.add((sheet.title, row))
                cursor[code] = i
                break
        non_training.append(dict(agency=code, group=label, activity=display_label(activity), subActivity=display_label(sub), target=target,
                                 achieved=achieved, source=source or f'{non_ws.title.strip()}!A{r}'))
    matched = sum(1 for x in non_training if x['achieved'] is not None)
    print(f'Targets: {len(training)} training rows, {len(non_training)} non-training rows '
          f'({matched} with an MPR achievement)')
    return dict(file=os.path.basename(path), training=training, nonTraining=non_training)


def main():
    if len(sys.argv) not in (4, 5):
        sys.exit(__doc__)
    mpr, udyam, out = sys.argv[1:4]
    meta = sys.argv[4] if len(sys.argv) == 5 else None
    previous = {}
    if os.path.exists(out):
        with open(out, encoding='utf-8') as fh:
            previous = json.load(fh)
    period, agencies, grand, iec, benefitted, mpr_wb = extract_mpr(mpr)
    state = previous.get('state') or dict(
        intro=('RAMP (Raising and Accelerating MSME Performance) is a World Bank-supported Central Sector Scheme, '
               'implemented in Telangana by the State Project Implementing Unit under the Directorate of Industries.'),
        tagline='Empowering MSMEs with targeted interventions, rapid formalisation, technology, funding and global access.',
        districts=33,
    )
    # With MetaReqData, the beneficiaries target is the sum of its training participant targets.
    if meta:
        state.pop('beneficiariesTarget', None)
    data = dict(
        generatedFrom=dict(mpr=os.path.basename(mpr), udyam=os.path.basename(udyam),
                           targets=os.path.basename(meta) if meta else None),
        period=period,
        currency='INR crore',
        state=state,
        finance=dict(**grand, iec=iec),
        msmesBenefitted=benefitted,
        agencies=agencies,
        udyam=extract_udyam(udyam),
    )
    if meta:
        data['targets'] = extract_targets(meta, mpr_wb)
    elif previous.get('targets'):
        data['targets'] = previous['targets']
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
        fh.write('\n')
    print(f'Wrote {out}: {len(agencies)} agencies, {sum(len(a["indicators"]) for a in agencies)} indicators, '
          f'{len(data["udyam"]["districts"])} districts, period {period}')


if __name__ == '__main__':
    main()
