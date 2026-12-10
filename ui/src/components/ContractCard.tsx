// Deploy a new contract, or use one that exists. The address is kept in
// localStorage for each network.
import { useState } from 'react';
import { savedAddress } from '../midnight/common';
import { Button, Card, Field, Input, Mono } from './ui';
import { callSteps, useTask } from './task';

export function ContractCard(props: {
  title: string;
  name: string;
  networkId: string;
  address: string | null;
  setAddress: (a: string | null) => void;
  deploy: () => Promise<string>;
  join: (address: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const task = useTask();
  const use = (a: string | null) => {
    savedAddress.set(props.networkId, props.name, a);
    props.setAddress(a);
  };
  if (props.address) {
    return (
      <Card title={props.title} actions={<Button variant="secondary" onClick={() => use(null)}>Use another contract</Button>}>
        <p className="text-sm text-slate-600">
          Contract: <Mono>{props.address}</Mono>
        </p>
      </Card>
    );
  }
  return (
    <Card title={props.title}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-80 flex-1">
          <Field label="Contract address">
            <Input value={text} onChange={(e) => setText(e.target.value.trim())} placeholder="64 hex characters" />
          </Field>
        </div>
        <Button
          disabled={task.busy || text.length === 0}
          onClick={() =>
            task.run('Open the contract', async () => {
              await props.join(text);
              use(text);
            })
          }
        >
          Open
        </Button>
        <span className="pb-2 text-sm text-slate-500">or</span>
        <Button
          variant="secondary"
          disabled={task.busy}
          onClick={() =>
            task.run('Deploy a new contract', async (p) => {
              p(`Deploy a new contract. ${callSteps}.`);
              use(await props.deploy());
            })
          }
        >
          Deploy new
        </Button>
      </div>
      {task.view}
    </Card>
  );
}
