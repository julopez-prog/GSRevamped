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
  const offering = row => ({
    course: { course_code: row.course?.course_code || row.course_code, title: row.course?.title },
    id: row.id, section: row.section, type: row.type, term_id: row.term_id, facility_id: row.facility_id,
    class_dates: dates(row), active_class_size: row.active_class_size, max_class_size: row.max_class_size,
    parent: row.parent && { id: row.parent.id, section: row.parent.section, type: row.parent.type,
      term_id: row.parent.term_id, facility_id: row.parent.facility_id, class_dates: dates(row.parent) },
  });

  globalThis.GradeSimAmis = { key, instructors, offering, maxAge: 60 * 60 * 1000 };
})();
