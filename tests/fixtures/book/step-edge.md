A tensor is like a NumPy array{{side:sq-3}}, with a few differences.

| | Tensor | NumPy array |
| --- | --- | --- |
| Device | Can live on a GPU and move between devices with `.to(device)` | Always lives in host memory on the CPU |
| Autograd | Records operations for automatic differentiation when `requires_grad=True` | No gradient tracking at all; you differentiate by hand |
| Ragged row |
| Default dtype | `float32`, chosen for speed and memory on accelerators | `float64`, chosen for numerical accuracy |

- [1] A list item that starts with a bracket.
- Line one  
[two] after a hard break.

```python
model = torch.nn.Sequential(torch.nn.Linear(784, 256), torch.nn.ReLU(), torch.nn.Linear(256, 10), torch.nn.LogSoftmax(dim=1))  # a very long line
weights_without_any_spaces_at_all_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa = 1
```
