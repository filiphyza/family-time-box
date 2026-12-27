import React from 'react';
import type { FamilyTreeData, FamilyTreePerson } from '../types';
import { lifeYears, nameWithoutYears, personLabel } from '../utils/people';
import { FAN_YEARS_SCALE, fanArcPath, fanLabel, fanPoint, fitFanLabel, type FanCell, type FanLayout, type FanLineage, type FanSegment } from '../utils/familyFan';

interface Props {
  tree: FamilyTreeData;
  layout: FanLayout;
  selectedId?: string;
  disabled?: boolean;
  relationshipLabels: Map<string, string>;
  selectLabel: string; // "Select"
  addParentLabel: string; // "Add parent of {name}"
  onSelect: (personId: string) => void;
  /** Missing for someone who may only look. */
  onAddParent?: (childId: string) => void;
  onFocusPerson: (personId: string) => void;
}

export const fanLineageClass = (lineage: FanLineage) => typeof lineage === 'number' ? `ft-fan-l${lineage}` : `ft-fan-${lineage}`;
const normalizedAngle = (angle: number) => ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);

// Always turned so names read left to right, as on the fan chart in the family research notes.
function SegmentLabel({ segment, name, years }: { segment: FanSegment; name: string; years: string }) {
  const label = fanLabel(segment, name, years);
  if (!label) return null;
  const middle = (segment.startAngle + segment.endAngle) / 2;
  const { x, y } = fanPoint((segment.innerRadius + segment.outerRadius) / 2, middle);
  const degrees = middle * 180 / Math.PI;
  const angle = normalizedAngle(middle);
  const rotation = label.radial ? (angle > Math.PI ? degrees + 90 : degrees - 90)
    : angle > Math.PI / 2 + 1e-6 && angle < Math.PI * 1.5 - 1e-6 ? degrees + 180 : degrees;
  return <g transform={`translate(${x.toFixed(2)},${y.toFixed(2)}) rotate(${rotation.toFixed(2)})`} aria-hidden="true">
    {label.lines.map((line, index) => <text key={index} className={line.years ? 'ft-fan-years' : 'ft-fan-name'} textAnchor="middle" y={line.y.toFixed(2)}
      fontSize={(line.years ? label.size * FAN_YEARS_SCALE : label.size).toFixed(2)}>{line.text}</text>)}
  </g>;
}

// People in the middle circle are written upright: first name, surname, years. Narrow slices drop the surname.
function CoreLabel({ cell, person, radius, cells }: { cell: FanCell; person: FamilyTreePerson; radius: number; cells: number }) {
  const years = lifeYears(person);
  const lines = person.firstName && person.lastName
    ? cells > 3 ? [person.firstName] : [person.firstName, nameWithoutYears({ ...person, name: person.lastName })]
    : [nameWithoutYears(person)];
  const width = cells === 1 ? radius * 1.8 : cells === 2 ? radius * (cell.endAngle - cell.startAngle < Math.PI - 0.2 ? 0.7 : 0.88) : Math.min(radius * 0.9, 2 * radius * 0.64 * Math.sin(Math.PI / cells) - 6);
  const longest = Math.max(...lines.map(line => line.length));
  const size = Math.max(9, Math.min(17, width / (longest * 0.52)));
  return <g transform={`translate(${cell.center.x.toFixed(2)},${cell.center.y.toFixed(2)})`} aria-hidden="true">
    {lines.map((line, index) => <text key={index} className="ft-fan-name" textAnchor="middle" fontSize={size}
      y={(index - (lines.length - 1) / 2) * size * 1.18 - (years ? size * 0.47 : -size * 0.35)}>{fitFanLabel(line, width + 1, size)}</text>)}
    {years && <text className="ft-fan-years" textAnchor="middle" fontSize={size * 0.77} y={(lines.length - 1) * size * 0.59 + size * 0.82}>{fitFanLabel(years, width, size * 0.77)}</text>}
  </g>;
}

export const FamilyFan: React.FC<Props> = ({ tree, layout, selectedId, disabled, relationshipLabels, selectLabel, addParentLabel, onSelect, onAddParent, onFocusPerson }) => {
  const people = new Map<string, FamilyTreePerson>(tree.people.map(person => [person.id, person]));
  const root = tree.rootId ? people.get(tree.rootId) : undefined;
  if (!root) return null;
  const size = layout.radius + 12;
  const activate = (event: React.KeyboardEvent, action: () => void) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    action();
  };
  const focus = (id: string) => { if (document.activeElement?.matches(':focus-visible')) onFocusPerson(id); };
  return (
    <svg className="ft-fan" width={size * 2} height={size * 2} viewBox={`${-size} ${-size} ${size * 2} ${size * 2}`} style={{ left: -size, top: -size }} data-testid="family-fan" data-generations={layout.generations}>
      {layout.core.map(cell => {
        const person = people.get(cell.personId)!;
        const relationship = relationshipLabels.get(person.id);
        return <g key={cell.personId} role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined} aria-label={`${selectLabel} ${person.name}`} aria-pressed={selectedId === person.id}
          aria-description={[relationship, lifeYears(person)].filter(Boolean).join(' · ')}
          className={`ft-fan-seg ft-fan-home ${person.id === root.id ? 'ft-fan-root' : ''} ${selectedId === person.id ? 'ft-fan-selected' : ''}`} data-fan-target="" data-person-id={person.id}
          onClick={() => !disabled && onSelect(person.id)} onKeyDown={event => !disabled && activate(event, () => onSelect(person.id))} onFocus={() => focus(person.id)}>
          <title>{[personLabel(person), relationship].filter(Boolean).join(' · ')}</title>
          {layout.core.length === 1 ? <circle className="ft-fan-cell" r={layout.centerRadius} /> : <path className="ft-fan-cell" d={cell.path} />}
          <CoreLabel cell={cell} person={person} radius={layout.centerRadius} cells={layout.core.length} />
        </g>;
      })}
      {layout.segments.map(segment => {
        const lineage = segment.lineage === null ? `ft-fan-home ${segment.personId === root.id ? 'ft-fan-root' : ''}` : fanLineageClass(segment.lineage);
        if (!segment.personId) {
          const child = people.get(segment.childId);
          const label = addParentLabel.replace('{name}', child ? personLabel(child) : '');
          const arcLength = (segment.innerRadius + segment.outerRadius) / 2 * (segment.endAngle - segment.startAngle);
          const mark = fanPoint((segment.innerRadius + segment.outerRadius) / 2, (segment.startAngle + segment.endAngle) / 2);
          const cell = <>
            <path className="ft-fan-cell" d={segment.path} />
            {arcLength > 12 && <text className="ft-fan-unknown" textAnchor="middle" x={mark.x.toFixed(2)} y={(mark.y + 5).toFixed(2)} fontSize={14} aria-hidden="true">?</text>}
          </>;
          if (!onAddParent) return <g key={segment.key} className={`ft-fan-seg ft-fan-stub ${lineage}`} style={{ pointerEvents: 'none' }} aria-hidden="true">{cell}</g>;
          return <g key={segment.key} role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined} aria-label={label} title={label}
            className={`ft-fan-seg ft-fan-stub ${lineage}`} data-fan-target="" data-fan-key={segment.key}
            onClick={() => !disabled && onAddParent(segment.childId)} onKeyDown={event => !disabled && activate(event, () => onAddParent(segment.childId))}>
            <title>{label}</title>
            {cell}
          </g>;
        }
        const person = people.get(segment.personId)!;
        const years = lifeYears(person);
        const relationship = relationshipLabels.get(person.id);
        return <g key={segment.key} role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined} aria-pressed={selectedId === person.id}
          aria-label={`${selectLabel} ${person.name}`} aria-description={[relationship, years].filter(Boolean).join(' · ')}
          className={`ft-fan-seg ${lineage} ${selectedId === person.id ? 'ft-fan-selected' : ''}`} style={{ '--fan-depth': segment.generation } as React.CSSProperties}
          data-fan-target="" data-person-id={person.id} data-fan-key={segment.key} data-generation={segment.generation}
          onClick={() => !disabled && onSelect(person.id)} onKeyDown={event => !disabled && activate(event, () => onSelect(person.id))} onFocus={() => focus(person.id)}>
          <title>{[personLabel(person), relationship].filter(Boolean).join(' · ')}</title>
          <path className="ft-fan-cell" d={segment.path} />
          <SegmentLabel segment={segment} name={nameWithoutYears(person)} years={years} />
        </g>;
      })}
      {/* The outline of the chosen person is drawn last so neighbouring cells never cover it. */}
      {layout.segments.filter(segment => segment.personId && segment.personId === selectedId).map(segment =>
        <path key={`selected-${segment.key}`} className="ft-fan-highlight" d={fanArcPath(segment.innerRadius, segment.outerRadius, segment.startAngle, segment.endAngle)} aria-hidden="true" />)}
      {layout.core.filter(cell => cell.personId === selectedId).map(cell => layout.core.length === 1
        ? <circle key={cell.personId} className="ft-fan-highlight" r={layout.centerRadius} aria-hidden="true" />
        : <path key={cell.personId} className="ft-fan-highlight" d={cell.path} aria-hidden="true" />)}
    </svg>
  );
};
