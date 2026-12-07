import { Button, Container, Group, Title } from '@mantine/core';
import tokens from './tokens.json';

export function App() {
  return (
    <Container component="main" py="xl">
      {/* color.primary → src/tokens.json (see design-system.json) */}
      <Title order={1} mb="md" c={tokens.color.primary.$value}>
        Design system MCP example
      </Title>
      {/* primary-action → Button (see design-system.json) */}
      <Group>
        <Button onClick={() => alert('Clicked')}>Primary action</Button>
        <Button onClick={() => alert('Look up Booking')}>Look up Booking</Button>
      </Group>
    </Container>
  );
}
