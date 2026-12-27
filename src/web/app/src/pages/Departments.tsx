// The departments on the People page: who leads each, who is in it, and the forms that add, change and close one.
import type { ReactNode } from 'react';
import { Building2, Crown, Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import { can } from '../api.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { EmptyState } from '../components/app.tsx';
import { FormAction, byField, type FormField } from '../components/forms.tsx';
import { Listed } from '../components/list.tsx';

export interface Department { id: string; name: string; lead?: string; people: string[]; products: string[] }
interface Member { id: string; login: string; position: string; department: string; status: string; manager?: string }
interface Props { departments: Department[]; people: Member[]; signInRequired: boolean; onDone: () => void }

const active = (people: Member[]) => people.filter((p) => p.status === 'active');
const leads = (people: Member[]) => [{ value: '', label: 'No one yet' }, ...active(people).map((p) => ({ value: p.id, label: `${p.id}, ${p.position}` }))];
const count = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

export function AddDepartment({ people, signInRequired, onDone, variant = 'outline' }: Props & { variant?: 'default' | 'outline' }) {
  if (!can('department-add')) return null;
  return <FormAction action="department-add" label="Add a department" variant={variant} icon={Plus} title="Add a department" submit="Add" onDone={onDone} description="Choose who leads it and who moves into it. You can also do that later."
    fields={[{ name: 'name', label: 'Name', required: true, placeholder: 'Engineering' }, { name: 'lead', label: 'Lead', kind: 'select', options: leads(people), value: '' },
      ...(active(people).length ? [{ name: 'people', label: 'People who move into it', kind: 'checks' as const, options: active(people).map((p) => ({ value: p.id, label: `${p.id}, now in ${p.department}` })) }] : []), ...byField(signInRequired)]} />;
}

/** One person's department, position and who they report to. */
export function MovePerson({ person, departments, people, signInRequired, onDone }: Props & { person: Member }) {
  if (!can('people-move')) return null;
  const here = departments.find((d) => d.people.includes(person.id));
  return <FormAction action="people-move" extra={{ id: person.id }} label="Change" size="sm" icon={Pencil} title={`Change where ${person.id} sits`} submit="Save" onDone={onDone} description="Their Google Drive folders and the documents opened for their department follow. Their authority and GitHub access stay."
    fields={[{ name: 'department', label: 'Department', kind: 'select', options: departments.map((d) => ({ value: d.id, label: d.name })), required: true, ...(here ? { value: here.id } : {}) }, { name: 'position', label: 'Position', required: true, value: person.position },
      { name: 'manager', label: 'Reports to', kind: 'select', options: [{ value: '', label: 'No one' }, ...active(people).filter((p) => p.id !== person.id).map((p) => p.id)], value: person.manager ?? '' }, ...byField(signInRequired)]} />;
}

function OneDepartment({ d, all, hire, onPerson }: { d: Department; all: Props; hire: (department: string) => ReactNode; onPerson: (id: string) => void }) {
  const { departments, people, signInRequired, onDone } = all;
  const outside = active(people).filter((p) => !d.people.includes(p.id)), others = departments.filter((x) => x.id !== d.id), held = d.people.length + d.products.length > 0;
  const by: FormField[] = byField(signInRequired);
  return (
    <Card className="flex flex-col">
      <CardHeader><div className="flex items-start gap-3"><span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/12 text-primary"><Building2 className="size-5" aria-hidden /></span>
        <div className="min-w-0 flex-1"><CardTitle>{d.name}</CardTitle><CardDescription>{d.lead ? `Led by ${d.lead}` : 'No lead yet'}{d.products.length ? ` · ${d.products.join(', ')}` : ''}</CardDescription></div>
        <Badge variant="secondary">{count(d.people.length)}</Badge></div></CardHeader>
      <CardContent className="pt-3">
        <Listed items={people.filter((p) => d.people.includes(p.id))} text={(p) => `${p.id} ${p.login} ${p.position}`} label={`people in ${d.name}`} size={8} loose>{(shown) => shown.length
          ? <ul className="divide-y rounded-lg border" aria-label={`People in ${d.name}`}>{shown.map((p) => <li key={p.id}><button type="button" onClick={() => onPerson(p.id)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50"><span className="font-medium">{p.id}</span>{p.id === d.lead ? <Crown className="size-3.5 text-primary" role="img" aria-label="Lead" /> : null}<span className="ml-auto truncate text-muted-foreground">{p.position}</span></button></li>)}</ul>
          : <p className="text-sm text-muted-foreground">No one is in it yet.</p>}</Listed></CardContent>
      {can('department-change') ? <CardFooter className="mt-auto flex-wrap gap-2">
        {outside.length ? <FormAction action="people-move" extra={{ department: d.id }} label="Move people in" size="sm" icon={UserPlus} title={`Move people into ${d.name}`} submit="Move them" onDone={onDone} description="Their Google Drive folders and the documents opened for their department follow. Their authority and GitHub access stay."
          fields={[{ name: 'people', label: 'People', kind: 'checks', required: true, options: outside.map((p) => ({ value: p.id, label: `${p.id}, now in ${p.department}` })) }, ...by]} /> : null}
        {hire(d.id)}
        <FormAction action="department-change" extra={{ id: d.id }} label="Edit" variant="ghost" size="sm" icon={Pencil} title={`Edit ${d.name}`} submit="Save" onDone={onDone} fields={[{ name: 'name', label: 'Name', required: true, value: d.name }, { name: 'lead', label: 'Lead', kind: 'select', options: leads(people), value: d.lead ?? '' }, ...by]} />
        {!held || others.length ? <FormAction action="department-remove" extra={{ id: d.id }} confirm label="Close" variant="ghost" size="sm" icon={Trash2} title={`Close ${d.name}?`} submit="Close it" onDone={onDone} description={held ? 'Its people and products go to the department you choose.' : 'No one is in it.'}
          fields={[...(held ? [{ name: 'to', label: 'They go to', kind: 'select' as const, required: true, options: others.map((x) => ({ value: x.id, label: x.name })) }] : []), ...by]} /> : null}
      </CardFooter> : null}
    </Card>
  );
}

export function Departments({ hire, onPerson, ...all }: Props & { /** The form that adds a new person to one department. */ hire: (department: string) => ReactNode; onPerson: (id: string) => void }) {
  if (!all.departments.length) return <Card><EmptyState icon={Building2} title="No departments yet" action={<AddDepartment {...all} variant="default" />}>A department groups people and the products they work on, and has a lead.</EmptyState></Card>;
  return <Listed items={all.departments} text={(d) => `${d.name} ${d.lead ?? ''} ${d.people.join(' ')} ${d.products.join(' ')}`} label="departments" size={12} loose>{(shown) => <div className="grid gap-4 @2xl:grid-cols-2">{shown.map((d) => <OneDepartment key={d.id} d={d} all={all} hire={hire} onPerson={onPerson} />)}</div>}</Listed>;
}
