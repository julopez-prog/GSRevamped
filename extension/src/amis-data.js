(function () {
  'use strict';
  const normalize = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
  const key = (term, course, section, type) => JSON.stringify([String(term), normalize(course), normalize(section), normalize(type)]);

  function instructors(rows, term) {
    const names = Object.create(null);
    for (const row of rows) {
      const course = row.course?.course_code || row.course_code;
      for (let c = row; c && course; c = c.parent) {
        if (!c.section || !c.type || c.hide_faculty || (c.term_id != null && String(c.term_id) !== String(term))) continue;
        const id = key(term, course, c.section, c.type);
        const users = (c.class_dates || []).map(date => date.faculty?.user);
        for (const entry of c.faculties || []) users.push(entry.faculty?.user);
        if (c.faculty?.user) users.push(c.faculty.user);
        for (const user of users) {
          if (!user) continue;
          const name = user.formatted_name || [user.first_name, user.middle_name, user.last_name].filter(Boolean).join(' ');
          if (typeof name !== 'string' || !name.trim()) continue;
          names[id] ||= [];
          if (!names[id].includes(name.trim())) names[id].push(name.trim());
        }
      }
    }
    return names;
  }

  const dates = row => (row?.class_dates || []).map(({ date, start_time, end_time }) => ({ date, start_time, end_time }));
  const offering = row => {
    const compact = {
      course: { course_code: row.course?.course_code || row.course_code, title: row.course?.title },
      id: row.id, section: row.section, type: row.type, term_id: row.term_id, facility_id: row.facility_id,
      class_dates: dates(row),
    };
    if (row.parent) {
      compact.parent = { id: row.parent.id, section: row.parent.section, type: row.parent.type,
        term_id: row.parent.term_id, facility_id: row.parent.facility_id, class_dates: dates(row.parent) };
    }
    return compact;
  };

  function meetingDays(value) {
    let text = normalize(value)
      .replace(/\bMONDAY\b|\bMON\b/g, 'M')
      .replace(/\bTUESDAY\b|\bTUES?\b|\bTU\b/g, 'T')
      .replace(/\bWEDNESDAY\b|\bWED\b/g, 'W')
      .replace(/\bTHURSDAY\b|\bTHU(?:R|RS)?\b/g, 'TH')
      .replace(/\bFRIDAY\b|\bFRI\b/g, 'F')
      .replace(/\bSATURDAY\b|\bSAT\b/g, 'S')
      .replace(/\bSUNDAY\b|\bSUN\b/g, 'SU');
    text = text.replace(/[^A-Z]/g, '');
    const days = new Set();
    for (let i = 0; i < text.length;) {
      const pair = text.slice(i, i + 2);
      if (pair === 'TH') { days.add('TH'); i += 2; }
      else if (pair === 'SU') { days.add('SU'); i += 2; }
      else if ('MTWFS'.includes(text[i])) { days.add(text[i]); i += 1; }
      else return [];
    }
    return [...days];
  }

  function minutes(value) {
    const match = String(value || '').trim().match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(AM|PM)?$/i);
    if (!match) return null;
    let hours = Number(match[1]);
    const mins = Number(match[2] || 0);
    if (mins > 59) return null;
    const meridiem = match[3]?.toUpperCase();
    if (meridiem) {
      if (hours < 1 || hours > 12) return null;
      hours %= 12;
      if (meridiem === 'PM') hours += 12;
    } else if (hours > 23) return null;
    return hours * 60 + mins;
  }

  function meetingsFromText(value) {
    const day = '(?:MONDAY|MON|TUESDAY|TUES|TUE|TU|THURSDAY|THURS|THUR|THU|TH|WEDNESDAY|WED|W|FRIDAY|FRI|SATURDAY|SAT|SUNDAY|SUN|SU|M|T|F|S)';
    const time = '(?:(?:0?[1-9]|1[0-2])(?::[0-5]\\d)?\\s*[AP]M|(?:[01]?\\d|2[0-3]):[0-5]\\d)';
    const expression = new RegExp(`\\b((?:${day})(?:\\s*[,/&+]?\\s*${day})*)\\s+(${time})\\s*(?:-|–|—|TO)\\s*(${time})\\b`, 'gi');
    const meetings = [];
    for (const match of String(value || '').matchAll(expression)) {
      meetings.push({ date: match[1], start_time: match[2], end_time: match[3] });
    }
    return meetings;
  }

  // A lecture and its lab/recit are one enrollment unit; they must not be
  // reported as two subjects overlapping each other.
  const sectionParent = value => {
    const section = normalize(value);
    const hyphenated = section.match(/^(.+)-\d+[A-Z]+$/);
    if (hyphenated?.[1]) return hyphenated[1];
    // Recit suffix before the compact pattern: AB1R belongs to AB1 (or AB if
    // AB1 is absent), not directly to AB. This also keeps WX1R -> WX1 -> WX.
    if (section.endsWith('R') && section.length > 1) return section.slice(0, -1);
    // Greedy so CD11C belongs to CD1, and wide enough for CPT components
    // such as ABE 52 B2C -> B.
    const compactChild = section.match(/^(.+)\d+[A-Z]+$/);
    if (compactChild?.[1]) return compactChild[1];
    return null;
  };

  const sectionUnit = value => {
    const section = normalize(value);
    const parent = sectionParent(section);
    // Keep the parent's digits: CD11C belongs to CD1, not to CD. A recit such
    // as WX1R is still paired with WX by the stripped-parent check below.
    return parent || section;
  };

  const sameUnitPair = (a, b) => {
    if (a === b) return true;
    const parentA = sectionParent(a);
    const parentB = sectionParent(b);
    if (parentA && parentA === b) return true;
    if (parentB && parentB === a) return true;
    const strippedA = parentA?.replace(/\d+$/, '');
    const strippedB = parentB?.replace(/\d+$/, '');
    if (strippedA && strippedA === b) return true;
    if (strippedB && strippedB === a) return true;
    // Two different child alternatives of one lecture are not one unit.
    if (parentA && parentB && parentA === parentB) return false;
    if (strippedA && strippedB && strippedA === strippedB) return false;
    return sectionUnit(a) === sectionUnit(b);
  };

  function scheduleConflicts(courses, offerings, term) {
    const sessions = [];
    const missing = [];
    // Explicit parent links are more reliable than section-name patterns for
    // CPT/recit components with unusual names.
    const explicitParent = new Map();
    for (const row of offerings || []) {
      const rowCode = normalize(row?.course?.course_code || row?.course_code);
      const section = normalize(row?.section);
      const parent = normalize(row?.parent?.section);
      if (!rowCode || !section || !parent || parent === section) continue;
      if (term != null && row?.parent?.term_id != null && String(row.parent.term_id) !== String(term)) continue;
      explicitParent.set(`${rowCode}|${section}`, parent);
    }
    for (const course of courses || []) {
      const code = normalize(course?.courseCode || course?.course || course?.code);
      for (const rawSection of course?.sections || []) {
        const section = normalize(rawSection);
        if (!code || !section) continue;
        const dates = [];
        let matchedRow = false;
        for (const row of offerings || []) {
          const rowCode = normalize(row?.course?.course_code || row?.course_code);
          if (rowCode !== code || (term != null && row?.term_id != null && String(row.term_id) !== String(term))) continue;
          if (normalize(row.section) === section) { matchedRow = true; dates.push(...(row.class_dates || [])); }
          if (normalize(row.parent?.section) === section &&
              (term == null || row.parent?.term_id == null || String(row.parent.term_id) === String(term))) {
            matchedRow = true;
            dates.push(...(row.parent.class_dates || []));
          }
        }
        const found = [];
        const seen = new Set();
        for (const date of dates) {
          const days = meetingDays(date?.date);
          const start = minutes(date?.start_time);
          const end = minutes(date?.end_time);
          if (!days.length || start == null || end == null || end <= start) continue;
          const key = `${days.slice().sort().join(',')}|${start}|${end}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({ courseCode: code, section, days, start, end });
        }
        // A TBA row exists but has no usable time: that is not missing AMIS data,
        // so it must not trigger the visual-overlap fallback.
        if (!found.length && !matchedRow) missing.push({ courseCode: code, section });
        sessions.push(...found);
      }
    }

    const conflicts = [];
    for (let i = 0; i < sessions.length; i++) {
      for (let j = i + 1; j < sessions.length; j++) {
        const a = sessions[i], b = sessions[j];
        const explicitSameUnit = explicitParent.get(`${a.courseCode}|${a.section}`) === b.section
          || explicitParent.get(`${b.courseCode}|${b.section}`) === a.section;
        if (a.courseCode === b.courseCode && (sameUnitPair(a.section, b.section) || explicitSameUnit)) continue;
        const days = a.days.filter(day => b.days.includes(day));
        if (days.length && a.start < b.end && b.start < a.end) {
          conflicts.push({ first: a, second: b, days, start: Math.max(a.start, b.start), end: Math.min(a.end, b.end) });
        }
      }
    }
    return { conflicts, missing };
  }

  globalThis.GradeSimAmis = {
    key, instructors, offering, meetingsFromText, scheduleConflicts, meetingDays, minutes,
    sectionUnit,
    maxAge: 60 * 60 * 1000,
  };
})();
