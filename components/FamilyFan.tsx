import React from 'react';
import type { FamilyTreeData, FamilyTreePerson } from '../types';
import { lifeYears, nameWithoutYears, personLabel } from '../utils/people';
import { fanArcPath, fanPoint, fitFanLabel, type FanLayout, type FanLineage, type FanSegment } from '../utils/familyFan';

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

// Names follow the ring where there is room (tangential) and run along the radius in thin slices,
// always turned so they read left to right, as on the fan chart in the family research notes.
function SegmentLabel({ segment, name, years }: { segment: FanSegment; name: string; years: string }) {
  const middle = (segment.startAngle + segment.endAngle) / 2;
  const radius = (segment.innerRadius + segment.outerRadius) / 2;
  const thickness = segment.outerRadius - segment.innerRadius;
  const arcLength = radius * (segment.endAngle - segment.startAngle);
  const { x, y } = fanPoint(radius, middle);
  const degrees = middle * 180 / Math.PI;
  const angle = normalizedAngle(middle);
  if (arcLength > thickness * 1.25) {
    const rotation = angle > Math.PI / 2 && angle < Math.PI * 1.5 ? degrees + 180 : degrees;
    const size = Math.min(16, thickness * 0.3, arcLength * 0.12);
    const shownName = fitFanLabel(name, arcLength - 10, size);
    const shownYears = years && fitFanLabel(years, arcLength - 10, size * 0.8);
    return <g transform={`translate(${x.toFixed(2)},${y.toFixed(2)}) rotate(${rotation.toFixed(2)})`} aria-hidden="true">
      <text className="ft-fan-name" textAnchor="middle" y={shownYears ? -size * 0.15 : size * 0.35} fontSize={size}>{shownName}</text>
      {shownYears && <text className="ft-fan-years" textAnchor="middle" y={size * 1.05} fontSize={size * 0.8}>{shownYears}</text>}
    </g>;
  }
  if (arcLength <= 9) return null;
  const rotation = angle > Math.PI ? degrees + 90 : degrees - 90;
  const twoLines = arcLength > 26 && Boolean(years);
  const size = Math.min(13, arcLength * (twoLines ? 0.36 : 0.6));
  return <g transform={`translate(${x.toFixed(2)},${y.toFixed(2)}) rotate(${rotation.toFixed(2)})`} aria-hidden="true">
    <text className="ft-fan-name" textAnchor="middle" y={twoLines ? -size * 0.1 : size * 0.35} fontSize={size}>{fitFanLabel(name, thickness - 8, size)}</text>
    {twoLines && <text className="ft-fan-years" textAnchor="middle" y={size * 0.95} fontSize={size * 0.8}>{fitFanLabel(years, thickness - 8, size * 0.8)}</text>}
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
  const rootYears = lifeYears(root);
  const rootLines = root.firstName && root.lastName ? [root.firstName, nameWithoutYears({ ...root, name: root.lastName })] : [nameWithoutYears(root)];
  return (
    <svg className="ft-fan" width={size * 2} height={size * 2} viewBox={`${-size} ${-size} ${size * 2} ${size * 2}`} style={{ left: -size, top: -size }} data-testid="family-fan" data-generations={layout.generations}>
      <g role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined} aria-label={`${selectLabel} ${root.name}`} aria-pressed={selectedId === root.id}
        className={`ft-fan-seg ft-fan-root ${selectedId === root.id ? 'ft-fan-selected' : ''}`} data-fan-target="" data-person-id={root.id}
        onClick={() => !disabled && onSelect(root.id)} onKeyDown={event => !disabled && activate(event, () => onSelect(root.id))} onFocus={() => focus(root.id)}>
        <circle className="ft-fan-cell" r={layout.centerRadius} />
        {rootLines.map((line, index) => <text key={index} className="ft-fan-name" textAnchor="middle" fontSize={17}
          y={(index - (rootLines.length - 1) / 2) * 20 - (rootYears ? 8 : -6)}>{fitFanLabel(line, layout.centerRadius * 1.8, 17)}</text>)}
        {rootYears && <text className="ft-fan-years" textAnchor="middle" fontSize={13} y={(rootLines.length - 1) * 10 + 14}>{rootYears}</text>}
      </g>
      {layout.segments.map(segment => {
        const lineage = fanLineageClass(segment.lineage);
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
      {selectedId === root.id && <circle className="ft-fan-highlight" r={layout.centerRadius} aria-hidden="true" />}
    </svg>
  );
};
